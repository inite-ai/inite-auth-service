import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { problemDocument } from '../../problem/problem';
import { refusalMark } from '../../problem/refusal';
import { fakeSettings } from '../../settings/settings.test-fixture';
import { settingDef } from '../../settings/settings.registry';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../../../security-events/security-events.test-fixture';
import { ChallengeGuard, RequiresChallenge } from '../challenge.guard';
import { ChallengeService } from '../challenge.service';

// Obvious dummies: not keys of any widget.
const ON = {
  TURNSTILE_ENABLED: 'true',
  TURNSTILE_SITE_KEY: 'site-key-dummy',
  TURNSTILE_SECRET_KEY: 'secret-key-dummy',
};

type Answer = Record<string, unknown> | 'timeout' | 'down' | number;

function build(env: Record<string, string | undefined> = ON, answer: Answer = { success: true }) {
  const used = new Set<string>();
  const redis = {
    setIfAbsent: jest.fn(async (key: string) => (used.has(key) ? false : (used.add(key), true))),
    del: jest.fn(async (key: string) => void used.delete(key)),
  };
  const counted: Array<Record<string, string>> = [];
  const metrics = {
    challengeVerifications: { inc: (labels: Record<string, string>) => void counted.push(labels) },
  };
  const config = {
    get: (_key: string, fallback?: string) =>
      _key === 'FRONTEND_URL' ? 'https://login.example.test' : fallback,
  };
  const service = new ChallengeService(
    fakeSettings(env),
    config as never,
    redis as never,
    metrics as never,
  );
  const calls: Array<{ url: string; body: URLSearchParams }> = [];
  const state = { answer };
  service.fetchImpl = (async (url: string, init: { body: URLSearchParams }) => {
    calls.push({ url: String(url), body: init.body });
    const a = state.answer;
    if (a === 'timeout') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    if (a === 'down') throw new TypeError('fetch failed');
    if (typeof a === 'number') return { ok: false, status: a, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => a };
  }) as never;
  return { service, calls, redis, counted, state };
}

const real = (extra: Record<string, unknown> = {}) => ({
  success: true,
  hostname: 'login.example.test',
  action: 'signup',
  'error-codes': [],
  ...extra,
});

describe('the challenge is off until it is configured', () => {
  it('every setting is a runtime one, off by default, and the secret is never shown', () => {
    expect(settingDef('TURNSTILE_ENABLED')).toMatchObject({ type: 'flag' });
    expect(settingDef('TURNSTILE_ENABLED')?.default).toBeUndefined();
    expect(settingDef('TURNSTILE_SECRET_KEY')).toMatchObject({ secret: true });
    expect(settingDef('TURNSTILE_SITE_KEY')?.secret).toBeUndefined();
    expect(settingDef('TURNSTILE_MODE')?.default).toBe('signup');
    expect(settingDef('TURNSTILE_FAIL_OPEN')?.default).toBeUndefined();
  });

  it('applies to nothing by default, and with the flag on but a key missing', () => {
    for (const env of [
      {},
      { TURNSTILE_ENABLED: 'true' },
      { ...ON, TURNSTILE_SECRET_KEY: undefined },
      { ...ON, TURNSTILE_SITE_KEY: ' ' },
    ]) {
      const { service } = build(env);
      expect(service.applies('signup')).toBe(false);
      expect(service.applies('signin')).toBe(false);
      expect(service.browserConfig()).toEqual({ enabled: false });
    }
  });

  it('`signup` covers the sign-up doors only; `all` also sign-in', () => {
    const signup = build(ON).service;
    expect([signup.applies('signup'), signup.applies('signin')]).toEqual([true, false]);
    const all = build({ ...ON, TURNSTILE_MODE: 'all' }).service;
    expect([all.applies('signup'), all.applies('signin')]).toEqual([true, true]);
    // A value that is neither is the narrower one.
    expect(build({ ...ON, TURNSTILE_MODE: 'everything' }).service.applies('signin')).toBe(false);
  });

  it('the browser gets the site key and which forms show the widget, never the secret', () => {
    const config = build({ ...ON, TURNSTILE_MODE: 'all' }).service.browserConfig();
    expect(config).toEqual({
      enabled: true,
      provider: 'turnstile',
      siteKey: 'site-key-dummy',
      protects: ['signup', 'signin'],
    });
    expect(JSON.stringify(config)).not.toContain('secret-key-dummy');
  });
});

describe('a token is verified with the verifier, for this hostname and this door, once', () => {
  it('passes a token the verifier accepts for the pages hostname and the door action', async () => {
    const { service, calls, counted } = build(ON, real());
    expect(await service.verify({ token: 'tok-1', action: 'signup', ip: '203.0.113.9' })).toEqual({
      result: 'passed',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(Object.fromEntries(calls[0]!.body)).toEqual({
      secret: 'secret-key-dummy',
      response: 'tok-1',
      remoteip: '203.0.113.9',
    });
    expect(counted).toEqual([{ action: 'signup', result: 'passed' }]);
  });

  it('refuses a missing or oversized token without asking the verifier', async () => {
    const { service, calls } = build(ON, real());
    expect(await service.verify({ token: undefined, action: 'signup' })).toEqual({
      result: 'failed',
      codes: ['missing-input-response'],
    });
    expect(await service.verify({ token: '  ', action: 'signup' })).toMatchObject({
      result: 'failed',
    });
    expect(await service.verify({ token: 'x'.repeat(3000), action: 'signup' })).toMatchObject({
      result: 'failed',
    });
    expect(calls).toHaveLength(0);
  });

  it('a token is used once: the second use is refused here, without a second question', async () => {
    const { service, calls } = build(ON, real());
    expect((await service.verify({ token: 'tok-1', action: 'signup' })).result).toBe('passed');
    expect(await service.verify({ token: 'tok-1', action: 'signup' })).toEqual({
      result: 'failed',
      codes: ['timeout-or-duplicate'],
    });
    expect(calls).toHaveLength(1);
  });

  it('refuses a token solved for another hostname or another door', async () => {
    const other = build(ON, real({ hostname: 'elsewhere.example.test' }));
    expect(await other.service.verify({ token: 't', action: 'signup' })).toEqual({
      result: 'failed',
      codes: ['hostname-mismatch'],
    });
    const door = build(ON, real({ action: 'login' }));
    expect(await door.service.verify({ token: 't', action: 'signup' })).toEqual({
      result: 'failed',
      codes: ['action-mismatch'],
    });
    const none = build(ON, real({ action: undefined }));
    expect((await none.service.verify({ token: 't', action: 'signup' })).result).toBe('failed');
  });

  it('refuses what the verifier refuses, with its codes', async () => {
    const { service } = build(ON, { success: false, 'error-codes': ['invalid-input-response'] });
    expect(await service.verify({ token: 't', action: 'signup' })).toEqual({
      result: 'failed',
      codes: ['invalid-input-response'],
    });
  });

  it("accepts the answer of Cloudflare's documented testing keys, which carries a placeholder hostname", async () => {
    const pass = build(ON, {
      success: true,
      hostname: 'example.com',
      metadata: { result_with_testing_key: true },
    });
    expect((await pass.service.verify({ token: 't', action: 'signup' })).result).toBe('passed');
    // The testing keys give every visitor one placeholder token: it is not held as used.
    expect((await pass.service.verify({ token: 't', action: 'login' })).result).toBe('passed');
    const fail = build(ON, {
      success: false,
      'error-codes': ['invalid-input-response'],
      metadata: { result_with_testing_key: true },
    });
    expect((await fail.service.verify({ token: 't', action: 'signup' })).result).toBe('failed');
  });

  it.each<[string, Answer, string]>([
    ['a timeout', 'timeout', 'timeout'],
    ['no connection', 'down', 'unreachable'],
    ['an error status', 502, 'http_502'],
    [
      'its own internal error',
      { success: false, 'error-codes': ['internal-error'] },
      'internal-error',
    ],
    [
      'a secret it does not know',
      { success: false, 'error-codes': ['invalid-input-secret'] },
      'invalid-input-secret',
    ],
  ])('%s is "unavailable", not a failed challenge', async (_name, answer, reason) => {
    const { service } = build(ON, answer);
    expect(await service.verify({ token: 't', action: 'signup' })).toEqual({
      result: 'unavailable',
      reason,
    });
  });

  it('a token the verifier never judged can be sent again', async () => {
    const { service, state } = build(ON, 'timeout');
    expect((await service.verify({ token: 'tok-1', action: 'signup' })).result).toBe('unavailable');
    state.answer = real();
    expect((await service.verify({ token: 'tok-1', action: 'signup' })).result).toBe('passed');
  });

  it('the endpoint is a runtime setting', async () => {
    const { service, calls } = build(
      { ...ON, TURNSTILE_VERIFY_URL: 'https://verify.example.test/v0' },
      real(),
    );
    await service.verify({ token: 't', action: 'signup' });
    expect(calls[0]?.url).toBe('https://verify.example.test/v0');
  });
});

describe('the guard on a door', () => {
  class Doors {
    @RequiresChallenge('signup', 'signup')
    register(): void {}
    @RequiresChallenge('signin', 'login')
    login(): void {}
    token(): void {}
  }

  let captured: CapturedSecurityEvents;
  beforeEach(() => {
    captured = captureSecurityEvents();
  });
  afterEach(() => captured.restore());

  function at(handler: keyof Doors, token?: string | string[]): ExecutionContext {
    const req = {
      method: 'POST',
      path: `/v1/auth/${handler}`,
      route: { path: `/v1/auth/${handler}` },
      headers: token === undefined ? {} : { 'x-turnstile-token': token },
    };
    return {
      getHandler: () => Doors.prototype[handler],
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
  }

  const guardOf = (service: ChallengeService) => new ChallengeGuard(new Reflector(), service);
  const refusal = async (work: Promise<boolean>) =>
    work.then(
      () => null,
      (error: unknown) => ({
        status: (error as HttpException).getStatus(),
        body: (error as HttpException).getResponse(),
      }),
    );

  it('does nothing while the challenge is off: no token is asked for, nobody is asked', async () => {
    const { service, calls } = build({}, real());
    expect(await guardOf(service).canActivate(at('register'))).toBe(true);
    expect(await guardOf(service).canActivate(at('login'))).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('a route that is not marked is never challenged, in any mode', async () => {
    const { service, calls } = build({ ...ON, TURNSTILE_MODE: 'all' }, real());
    expect(await guardOf(service).canActivate(at('token'))).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('`signup` mode: a sign-up door needs a token, a sign-in door does not', async () => {
    const { service } = build(ON, real());
    const guard = guardOf(service);
    expect(await guard.canActivate(at('login'))).toBe(true);
    expect(await refusal(guard.canActivate(at('register')))).toMatchObject({
      status: 403,
      body: { error: 'challenge_failed' },
    });
    expect(await guard.canActivate(at('register', 'tok-1'))).toBe(true);
  });

  it('`all` mode: the sign-in door needs one too, for its own action', async () => {
    const { service } = build({ ...ON, TURNSTILE_MODE: 'all' }, real({ action: 'login' }));
    const guard = guardOf(service);
    expect(await refusal(guard.canActivate(at('login')))).toMatchObject({ status: 403 });
    expect(await guard.canActivate(at('login', 'tok-1'))).toBe(true);
    // The same answer is for `login`: it does not open the sign-up door.
    expect(await refusal(guard.canActivate(at('register', 'tok-2')))).toMatchObject({
      status: 403,
    });
  });

  it('a failed challenge is a 403 and a security event with the route, the action and the codes', async () => {
    const { service } = build(ON, { success: false, 'error-codes': ['invalid-input-response'] });
    expect(
      await refusal(guardOf(service).canActivate(at('register', 'Bad.Token.Value'))),
    ).toMatchObject({ status: 403 });
    expect(captured.records).toHaveLength(1);
    expect(captured.records[0]).toMatchObject({
      event: 'challenge.failed',
      outcome: 'refused',
      reason: 'challenge_failed',
      details: {
        verifier: 'invalid-input-response',
        route: 'POST /v1/auth/register',
        challengeAction: 'signup',
        codes: ['invalid-input-response'],
      },
    });
    expect(captured.lines.join('\n')).not.toContain('Bad.Token.Value');
    expect(captured.lines.join('\n')).not.toContain('secret-key-dummy');
  });

  it('an unreachable verifier refuses with a retryable 503 by default', async () => {
    const { service } = build(ON, 'timeout');
    expect(await refusal(guardOf(service).canActivate(at('register', 'tok-1')))).toMatchObject({
      status: 503,
      body: { error: 'challenge_unavailable' },
    });
    expect(captured.records[0]).toMatchObject({
      event: 'challenge.unavailable',
      outcome: 'failure',
      reason: 'challenge_unavailable',
      details: { letThrough: false, verifier: 'timeout' },
    });
  });

  it('both refusals name their problem code and keep the members they always had', async () => {
    const failed: unknown = await guardOf(build(ON, { success: false, 'error-codes': ['invalid-input-response'] }).service)
      .canActivate(at('register', 'Bad.Token.Value'))
      .catch((e: unknown) => e);
    expect(refusalMark(failed)).toEqual({ code: 'challenge_failed', reason: 'challenge_failed' });
    expect(problemDocument(failed)).toMatchObject({
      status: 403,
      body: {
        code: 'challenge_failed',
        statusCode: 403,
        error: 'challenge_failed',
        message: 'The verification challenge was not completed. Complete it and try again.',
      },
    });

    const unchecked: unknown = await guardOf(build(ON, 'timeout').service)
      .canActivate(at('register', 'tok-1'))
      .catch((e: unknown) => e);
    expect(refusalMark(unchecked)).toEqual({ code: 'challenge_unavailable', reason: 'challenge_unavailable' });
    expect(problemDocument(unchecked)).toMatchObject({
      status: 503,
      body: {
        code: 'challenge_unavailable',
        statusCode: 503,
        error: 'challenge_unavailable',
        message: 'The verification challenge could not be checked right now. Try again in a moment.',
      },
    });
  });

  it('with TURNSTILE_FAIL_OPEN an unreachable verifier lets the request through, and that is recorded', async () => {
    const { service } = build({ ...ON, TURNSTILE_FAIL_OPEN: 'true' }, 'down');
    expect(await guardOf(service).canActivate(at('register', 'tok-1'))).toBe(true);
    expect(captured.records[0]).toMatchObject({
      event: 'challenge.unavailable',
      details: { letThrough: true },
    });
    // A failed challenge is still refused: fail-open is about the verifier, not the visitor.
    const failing = build(
      { ...ON, TURNSTILE_FAIL_OPEN: 'true' },
      { success: false, 'error-codes': ['invalid-input-response'] },
    );
    expect(
      await refusal(guardOf(failing.service).canActivate(at('register', 'tok-2'))),
    ).toMatchObject({ status: 403 });
  });
});
