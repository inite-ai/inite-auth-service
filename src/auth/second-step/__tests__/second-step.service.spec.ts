import { BadRequestException, HttpException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { PrismaService } from '../../../prisma/prisma.service';
import type { SecondFactorService } from '../../../identity/second-factor.service';
import { refusal } from '../../../common/problem/refusal';
import { resetSecurityEventSinks, type SecurityEventSinks } from '../../../security-events/emit';
import type { AuthService } from '../../auth.service';
import { completeFirstFactor, connectSecondStepGate } from '../../session/first-factor';
import { fakeBrowser } from '../../session/session.test-fixture';
import { SECOND_STEP_TTL_MS, SecondStepService } from '../second-step.service';

const USER = {
  id: 'user-1',
  did: 'did:inite:1',
  email: 'a@example.test',
  emailVerified: true,
  name: 'A',
};

function setup(account: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    ...USER,
    metadata: {},
    twoFactorEnabled: true,
    ...account,
  };
  const prisma = { user: { findUnique: jest.fn(async () => (row.gone ? null : { ...row })) } };
  const secondFactor = {
    verify: jest.fn(async (_userId: string, code: string) => {
      if (code === '123456') return 'totp' as const;
      if (code === 'AAAA1111') return 'backup-code' as const;
      throw refusal(
        new BadRequestException('Invalid verification code'),
        'invalid_code',
        'second_factor_failed',
      );
    }),
  };
  const auth = { generateTokenForUser: jest.fn(() => 'first-party-token') };
  const config = {
    get: (key: string, fallback?: string) =>
      key === 'FRONTEND_URL'
        ? 'https://auth.example.test'
        : key === 'SESSION_SECRET'
          ? 'secret'
          : fallback,
  };
  const service = new SecondStepService(
    prisma as unknown as PrismaService,
    config as unknown as ConfigService,
    secondFactor as unknown as SecondFactorService,
    auth as unknown as AuthService,
  );
  return { row, prisma, secondFactor, auth, service };
}

const first = { sessionSecret: 'secret', userId: USER.id, amr: ['pwd'], door: 'password' as const };
const as = <T>(value: unknown) => value as T;
const door = (browser: ReturnType<typeof fakeBrowser>, over: Record<string, unknown> = {}) =>
  completeFirstFactor(as<Request>(browser.req), as<Response>(browser.res), { ...first, ...over });
const finish = (
  service: SecondStepService,
  browser: ReturnType<typeof fakeBrowser>,
  code = '123456',
) => service.complete(as<Request>(browser.req), as<Response>(browser.res), code);
const statusOf = (attempt: Promise<unknown>) =>
  attempt.then(
    () => 'ok' as const,
    (e: unknown) => (e as HttpException).getStatus(),
  );

let events: Array<Record<string, unknown>>;
beforeEach(() => {
  events = [];
  resetSecurityEventSinks({
    write: (line) => void events.push(JSON.parse(line) as Record<string, unknown>),
  } as SecurityEventSinks);
});
afterEach(() => {
  connectSecondStepGate(undefined);
  resetSecurityEventSinks();
  jest.restoreAllMocks();
});
const eventsNamed = (name: string) => events.filter((e) => e.event === name);

describe('after the first factor of an account with two-factor on', () => {
  it('binds no session, hands out no token, and leaves the pending step in a new session', async () => {
    setup();
    const browser = fakeBrowser({ userId: 'somebody-before', authAt: 1 });
    const outcome = await door(browser);

    expect(outcome).toEqual({
      pending: true,
      answer: { mfa_required: true },
      redirectTo: 'https://auth.example.test/login/second-step',
    });
    expect(browser.req.session.id).toBe('sid-1');
    expect(browser.req.session.userId).toBeUndefined();
    expect(browser.req.session.authAt).toBeUndefined();
    expect(browser.req.session.amr).toBeUndefined();
    expect(browser.req.session.secondStep).toMatchObject({
      userId: USER.id,
      amr: ['pwd'],
      door: 'password',
    });
    expect(browser.stored.has('sid-0')).toBe(false);
    expect(browser.cookie()?.startsWith('s:sid-1.')).toBe(true);
  });

  it('records that the second step was opened, and no sign-in', async () => {
    setup();
    await door(fakeBrowser());
    expect(eventsNamed('signin.challenge_issued')).toEqual([
      expect.objectContaining({
        door: 'totp',
        subjectUserId: USER.id,
        details: { firstFactor: 'password', amr: ['pwd'] },
      }),
    ]);
    expect(eventsNamed('signin.succeeded')).toEqual([]);
  });

  it('signs an account without two-factor in as before', async () => {
    setup({ twoFactorEnabled: false });
    const browser = fakeBrowser();
    await expect(door(browser)).resolves.toEqual({ pending: false });
    expect(browser.req.session).toMatchObject({ userId: USER.id, amr: ['pwd'] });
    expect(browser.req.session.secondStep).toBeUndefined();
  });

  it('does not ask a passkey that verified its holder, and asks one that did not', async () => {
    setup();
    const verified = fakeBrowser();
    await expect(door(verified, { amr: ['fido', 'mfa'], door: 'passkey' })).resolves.toEqual({
      pending: false,
    });
    const touched = fakeBrowser();
    await expect(door(touched, { amr: ['fido'], door: 'passkey' })).resolves.toMatchObject({
      pending: true,
    });
    expect(touched.req.session.userId).toBeUndefined();
  });

  it('refuses the door when there is no session to keep the step in', async () => {
    setup();
    const res = { cookie: jest.fn() };
    await expect(
      completeFirstFactor({} as Request, as<Response>(res), first),
    ).rejects.toMatchObject({ status: 503 });
  });
});

describe('a server whose gate is not connected', () => {
  it('completes no sign-in at all, rather than skipping the question', async () => {
    connectSecondStepGate(undefined);
    const browser = fakeBrowser();
    await expect(door(browser)).rejects.toThrow('not connected');
    expect(browser.req.session.userId).toBeUndefined();
  });
});

describe('the second step', () => {
  it('binds the session with both factors and answers as the door would have', async () => {
    const { service, auth } = setup();
    const browser = fakeBrowser();
    await door(browser, { oauthParams: { clientId: 'app' } });
    const done = await finish(service, browser);

    expect(done).toEqual({
      access_token: 'first-party-token',
      user: { id: USER.id, did: USER.did, email: USER.email, name: USER.name },
      oauth_params: { clientId: 'app' },
      return_to: null,
    });
    expect(browser.req.session.id).toBe('sid-2');
    expect(browser.req.session).toMatchObject({ userId: USER.id, amr: ['pwd', 'totp', 'mfa'] });
    expect(typeof browser.req.session.authAt).toBe('number');
    expect(browser.req.session.secondStep).toBeUndefined();
    expect(auth.generateTokenForUser).toHaveBeenCalledTimes(1);
    expect(eventsNamed('signin.succeeded')).toEqual([
      expect.objectContaining({
        door: 'password',
        subjectUserId: USER.id,
        details: { amr: ['pwd', 'totp', 'mfa'], secondFactor: 'totp' },
      }),
    ]);
  });

  it('says a backup code was a backup code, and returns where a redirect door was going', async () => {
    const { service } = setup();
    const browser = fakeBrowser();
    await door(browser, {
      amr: ['federated'],
      door: 'federation',
      returnTo: 'https://auth.example.test/login?client_id=app',
    });
    const done = await finish(service, browser, 'AAAA1111');
    expect(done.return_to).toBe('https://auth.example.test/login?client_id=app');
    expect(browser.req.session.amr).toEqual(['federated', 'backup-code', 'mfa']);
  });

  it('is used once: the same browser cannot complete it again', async () => {
    const { service } = setup();
    const browser = fakeBrowser();
    await door(browser);
    await finish(service, browser);
    expect(await statusOf(finish(service, browser))).toBe(401);
  });

  it("is this browser's alone: another browser has nothing to complete", async () => {
    const { service, secondFactor } = setup();
    await door(fakeBrowser());
    const other = fakeBrowser();
    expect(await statusOf(finish(service, other))).toBe(401);
    expect(secondFactor.verify).not.toHaveBeenCalled();
    expect(other.req.session.userId).toBeUndefined();
  });

  it('lapses after five minutes', async () => {
    const { service, secondFactor } = setup();
    const browser = fakeBrowser();
    const now = Date.now();
    await door(browser);
    jest.spyOn(Date, 'now').mockReturnValue(now + SECOND_STEP_TTL_MS + 1000);
    expect(service.status(as<Request>(browser.req))).toEqual({ pending: false });
    expect(await statusOf(finish(service, browser))).toBe(401);
    expect(secondFactor.verify).not.toHaveBeenCalled();
  });

  it('keeps the step after a wrong code, binds nothing, and records the refusal at the first door', async () => {
    const { service } = setup();
    const browser = fakeBrowser();
    await door(browser);
    expect(await statusOf(finish(service, browser, '000000'))).toBe(400);
    expect(browser.req.session.userId).toBeUndefined();
    expect(eventsNamed('signin.refused')).toEqual([
      expect.objectContaining({
        door: 'password',
        reason: 'second_factor_failed',
        subjectUserId: USER.id,
      }),
    ]);
    await expect(finish(service, browser)).resolves.toMatchObject({
      access_token: 'first-party-token',
    });
  });

  it('refuses an account disabled since the first factor, and drops the step', async () => {
    const { service, row, secondFactor } = setup();
    const browser = fakeBrowser();
    await door(browser);
    row.disabledAt = new Date();
    expect(await statusOf(finish(service, browser))).toBe(401);
    expect(secondFactor.verify).not.toHaveBeenCalled();
    expect(browser.req.session.secondStep).toBeUndefined();
    expect(browser.req.session.userId).toBeUndefined();
    expect(eventsNamed('signin.refused')[0]).toMatchObject({ reason: 'account_disabled' });
  });

  it('ends the step when two-factor was removed meanwhile: the person signs in again', async () => {
    const { service, row } = setup();
    const browser = fakeBrowser();
    await door(browser);
    row.twoFactorEnabled = false;
    expect(await statusOf(finish(service, browser))).toBe(401);
    expect(browser.req.session.secondStep).toBeUndefined();
  });

  it('tells the page only whether a step is pending and for how long', async () => {
    const { service } = setup();
    const browser = fakeBrowser();
    expect(service.status(as<Request>(browser.req))).toEqual({ pending: false });
    await door(browser);
    const status = service.status(as<Request>(browser.req));
    expect(status.pending).toBe(true);
    expect(status.expires_in).toBeGreaterThan(290);
    expect(Object.keys(status).sort()).toEqual(['expires_in', 'pending']);
  });
});
