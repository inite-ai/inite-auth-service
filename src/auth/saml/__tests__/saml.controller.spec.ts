import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { SamlController } from '../saml.controller';
import { SamlService } from '../saml.service';
import { SamlAccountService } from '../saml-account.service';
import { SamlConnectionStore } from '../saml-connection.store';
import { RedisService } from '../../../common/redis.service';
import { fakeSettings } from '../../../common/settings/settings.test-fixture';
import * as emit from '../../../security-events/emit';
import { BASE, connection, samlResponse, sharedRedis } from './saml-idp';
import { fakeSecondStepGate } from '../../session/first-factor.test-fixture';

let secondStep: ReturnType<typeof fakeSecondStepGate>;
beforeEach(() => {
  secondStep = fakeSecondStepGate();
});
afterEach(() => secondStep.restore());

const ENV: Record<string, string> = {
  SAML_ENABLED: 'true',
  OIDC_ISSUER: BASE,
  FRONTEND_URL: BASE,
  SESSION_SECRET: 'test-session-secret',
};
const COOKIE = '__Host-inite.saml';

function fakeRes() {
  return { cookie: jest.fn(), clearCookie: jest.fn(), redirect: jest.fn() };
}

function fakeReq(cookies: Record<string, string>) {
  const session = {
    id: 'sid-1',
    userId: undefined as string | undefined,
    amr: undefined as string[] | undefined,
    regenerate: (cb: (e?: unknown) => void) => cb(),
    save: (cb: (e?: unknown) => void) => cb(),
  };
  return { cookies, session };
}

/** One instance of the service: its own controller over a store others may share. */
function instance(redis: RedisService, resolve: jest.Mock = jest.fn(async () => ({ id: 'u1' }))) {
  const config = {
    get: (k: string, fallback?: unknown) => ENV[k] ?? fallback,
  } as unknown as ConfigService;
  const store = {
    findEnabledBySlug: jest.fn(async () => connection()),
  } as unknown as SamlConnectionStore;
  const controller = new SamlController(
    store,
    new SamlService(config, fakeSettings(ENV), redis),
    { resolve } as unknown as SamlAccountService,
    config,
  );
  return { controller, resolve };
}

async function start(
  controller: SamlController,
): Promise<{ requestId: string; cookie: unknown[] }> {
  const res = fakeRes();
  await controller.start('acme', '/account', res as unknown as Response);
  const cookie = res.cookie.mock.calls[0] as unknown[];
  expect(String(res.redirect.mock.calls[0][0])).toContain('https://idp.acme.test/sso?SAMLRequest=');
  return { requestId: cookie[1] as string, cookie };
}

async function acs(
  controller: SamlController,
  body: Record<string, string>,
  cookies: Record<string, string>,
) {
  const req = fakeReq(cookies);
  const res = fakeRes();
  await controller.acs('acme', body, req as unknown as Request, res as unknown as Response);
  return { req, res, to: String(res.redirect.mock.calls[0][0]) };
}

/**
 * SP-initiated sign-in end to end: the request leaves one instance, the
 * answer arrives at another, and it signs in only the browser that started
 * it, once.
 */
describe('SAML start → ACS', () => {
  let events: jest.SpyInstance;
  beforeEach(() => {
    events = jest.spyOn(emit, 'emitSecurityEvent').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const refusedFor = () => events.mock.calls.map(([e]) => (e as { reason?: string }).reason);

  it('start binds the request to the browser with a cookie the cross-site POST brings back', async () => {
    const { cookie, requestId } = await start(instance(sharedRedis()).controller);
    expect(cookie[0]).toBe(COOKIE);
    expect(requestId).toMatch(/^_[0-9a-f]{40}$/);
    expect(cookie[2]).toEqual(
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'none', path: '/' }),
    );
  });

  it('a request started on one instance signs the person in on another', async () => {
    const redis = sharedRedis();
    const { requestId } = await start(instance(redis).controller);
    const other = instance(redis);
    const { req, res, to } = await acs(
      other.controller,
      { SAMLResponse: samlResponse({ inResponseTo: requestId }), RelayState: '/account' },
      { [COOKIE]: requestId },
    );
    expect(req.session.userId).toBe('u1');
    expect(req.session.amr).toEqual(['federated', 'saml']);
    expect(to).toBe(`${BASE}/account`);
    expect(res.clearCookie).toHaveBeenCalledWith(COOKIE, expect.objectContaining({ path: '/' }));
    expect(other.resolve).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'acme' }),
      expect.objectContaining({ provider: 'saml:acme', subject: 'alice@acme.test' }),
    );
  });

  it('an unsolicited response signs nobody in', async () => {
    const { controller, resolve } = instance(sharedRedis());
    const { requestId } = await start(controller);
    const { req, to } = await acs(
      controller,
      { SAMLResponse: samlResponse() },
      { [COOKIE]: requestId },
    );
    expect(req.session.userId).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
    expect(to).toBe(`${BASE}/login?federation_error=saml_failed`);
  });

  it('a replayed response signs nobody in the second time', async () => {
    const redis = sharedRedis();
    const { controller } = instance(redis);
    const { requestId } = await start(controller);
    const body = { SAMLResponse: samlResponse({ inResponseTo: requestId }) };
    expect((await acs(controller, body, { [COOKIE]: requestId })).req.session.userId).toBe('u1');
    const again = await acs(instance(redis).controller, body, { [COOKIE]: requestId });
    expect(again.req.session.userId).toBeUndefined();
    expect(again.to).toBe(`${BASE}/login?federation_error=saml_failed`);
  });

  it.each([
    ['no cookie', {}],
    ['the cookie of another request', { [COOKIE]: `_${'0'.repeat(40)}` }],
  ])(
    'a valid answer opened in a browser that did not start it (%s) signs nobody in',
    async (_n, cookies) => {
      const { controller, resolve } = instance(sharedRedis());
      const { requestId } = await start(controller);
      const body = { SAMLResponse: samlResponse({ inResponseTo: requestId }) };
      const { req, to } = await acs(controller, body, cookies);
      expect(req.session.userId).toBeUndefined();
      expect(resolve).not.toHaveBeenCalled();
      expect(to).toBe(`${BASE}/login?federation_error=saml_failed`);
      expect(refusedFor()).toEqual(['state_mismatch']);
      // The attempt used the answer up: the starting browser cannot be signed in with it later either.
      const late = await acs(controller, body, { [COOKIE]: requestId });
      expect(late.req.session.userId).toBeUndefined();
    },
  );

  it('the event records why an account was refused; the page gets a code it has words for', async () => {
    const { SamlAccountService: Real } =
      jest.requireActual<typeof import('../saml-account.service')>('../saml-account.service');
    const prisma = {
      organization: { findUnique: jest.fn(async () => ({ id: 'org-1' })) },
      oAuthIdentity: { findUnique: jest.fn(async () => null), create: jest.fn() },
      user: {
        findUnique: jest.fn(async () => ({ id: 'member', disabledAt: null, metadata: null })),
      },
      membership: { findUnique: jest.fn(async () => ({ status: 'active', provisionedAt: null })) },
    };
    const accounts = new Real(prisma as never, { createIdentity: jest.fn() } as never);
    const { controller } = instance(sharedRedis(), jest.fn(accounts.resolve.bind(accounts)));
    const { requestId } = await start(controller);
    const { req, to } = await acs(
      controller,
      { SAMLResponse: samlResponse({ inResponseTo: requestId }) },
      { [COOKIE]: requestId },
    );
    expect(req.session.userId).toBeUndefined();
    expect(prisma.oAuthIdentity.create).not.toHaveBeenCalled();
    expect(to).toBe(`${BASE}/login?federation_error=saml_not_connected`);
    expect(refusedFor()).toEqual(['identity_not_linked']);
  });
});
