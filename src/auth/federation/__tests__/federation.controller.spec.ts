import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { FederationController } from '../federation.controller';
import { FederationService } from '../federation.service';
import { FederationProviders } from '../federation-providers.service';
import { FederationConfigStore } from '../federation-config.store';
import { FederationEmailConflictError } from '../contracts/federation-email-conflict.error';
import { extractOAuthParams } from '../contracts/oauth-passthrough';
import { PrismaService } from '../../../prisma/prisma.service';
import { RedisService } from '../../../common/redis.service';
import { IdentityService } from '../../../identity/identity.service';
import { refusal } from '../../../common/problem/refusal';
import * as emit from '../../../security-events/emit';

const LOGIN = 'https://auth.example';
const API = 'https://auth-api.example';
const COOKIE = '__Host-inite.fed';

function config(env: Record<string, string | undefined>): ConfigService {
  return { get: (k: string, fallback?: unknown) => env[k] ?? fallback } as unknown as ConfigService;
}

function providersWith(env: Record<string, string | undefined>): FederationProviders {
  return new FederationProviders(config(env), {
    getEntry: () => null,
  } as unknown as FederationConfigStore);
}

/**
 * The provider sends the browser back to the URL registered with it. The
 * login page starts the flow on its own host, where the state cookie is set,
 * so that is the host the callback has to be on.
 */
describe('the federation callback URL is on the host the flow starts on', () => {
  it("is built from the login page's host, not the issuer's", () => {
    const providers = providersWith({ FRONTEND_URL: `${LOGIN}/`, OIDC_ISSUER: API });
    expect(providers.redirectUri('google')).toBe(`${LOGIN}/v1/auth/oauth/google/callback`);
  });

  it('FEDERATION_REDIRECT_BASE still overrides', () => {
    const providers = providersWith({
      FEDERATION_REDIRECT_BASE: 'https://sso.example',
      FRONTEND_URL: LOGIN,
      OIDC_ISSUER: API,
    });
    expect(providers.redirectUri('github')).toBe(
      'https://sso.example/v1/auth/oauth/github/callback',
    );
  });

  it('falls back to the issuer for a deployment that names no login page', () => {
    expect(providersWith({ OIDC_ISSUER: API }).redirectUri('oidc')).toBe(
      `${API}/v1/auth/oauth/oidc/callback`,
    );
  });
});

describe('the customer-lane parameters survive a provider round-trip', () => {
  it('organization and customer are carried with the rest of the request', () => {
    expect(
      extractOAuthParams({ client_id: 'shop', organization: 'acme', customer: '1', other: 'x' }),
    ).toEqual({ client_id: 'shop', organization: 'acme', customer: '1' });
  });
});

function memoryRedis() {
  const store = new Map<string, string>();
  return {
    set: async (k: string, v: string) => void store.set(k, v),
    getDel: async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    },
  };
}

function fakeRes() {
  return { cookie: jest.fn(), clearCookie: jest.fn(), redirect: jest.fn() };
}

function fakeReq(cookies: Record<string, string>) {
  const session = {
    id: 'sid-1',
    userId: undefined as string | undefined,
    regenerate: (cb: (e?: unknown) => void) => cb(),
    save: (cb: (e?: unknown) => void) => cb(),
  };
  return { cookies, session };
}

const REQUEST = {
  client_id: 'inite-shop',
  redirect_uri: 'https://shop.example/cb',
  state: 'rp-state',
};

/**
 * A failed round-trip lands on the login page with the request the person
 * was in the middle of, and the security event says why it failed.
 */
describe('a failed federation callback', () => {
  let events: jest.SpyInstance;
  beforeEach(() => {
    events = jest.spyOn(emit, 'emitSecurityEvent').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  function make(resolveUser: () => Promise<never>) {
    const env = { FRONTEND_URL: LOGIN, OIDC_ISSUER: API, SESSION_SECRET: 'test-session-secret' };
    const providers = {
      resolveConfig: () => ({
        id: 'google',
        clientId: 'c',
        clientSecret: 's',
        scopes: ['openid'],
        usesPkce: true,
      }),
      getEndpoints: async () => ({
        authorizationEndpoint: 'https://idp.example/auth',
        tokenEndpoint: 'https://idp.example/token',
      }),
      redirectUri: () => `${LOGIN}/v1/auth/oauth/google/callback`,
      exchangeCode: async () => ({ access_token: 'at' }),
      fetchProfile: async () => ({ provider: 'google', subject: 's1' }),
    };
    const service = new FederationService(
      {} as PrismaService,
      memoryRedis() as unknown as RedisService,
      {} as IdentityService,
      providers as unknown as FederationProviders,
    );
    jest.spyOn(service, 'resolveUser').mockImplementation(resolveUser);
    return new FederationController(service, config(env));
  }

  async function roundTrip(
    controller: FederationController,
    cookie?: (state: string) => Record<string, string>,
  ) {
    const startRes = fakeRes();
    await controller.start('google', REQUEST, startRes as unknown as Response);
    const state = startRes.cookie.mock.calls[0][1] as string;
    const req = fakeReq(cookie ? cookie(state) : { [COOKIE]: state });
    const res = fakeRes();
    await controller.callback(
      'google',
      { code: 'c0de', state },
      req as unknown as Request,
      res as unknown as Response,
    );
    return { req, to: new URL(res.redirect.mock.calls[0][0] as string) };
  }

  const reasons = () => events.mock.calls.map(([e]) => (e as { reason?: string }).reason);

  it('keeps the request, and records the refusal by its own reason', async () => {
    const disabled = refusal(
      new UnauthorizedException('Invalid credentials'),
      'bad_credentials',
      'account_disabled',
    );
    const { req, to } = await roundTrip(make(async () => Promise.reject(disabled)));
    expect(req.session.userId).toBeUndefined();
    expect(`${to.origin}${to.pathname}`).toBe(`${LOGIN}/login`);
    expect(to.searchParams.get('federation_error')).toBe('federation_failed');
    expect(to.searchParams.get('client_id')).toBe('inite-shop');
    expect(to.searchParams.get('redirect_uri')).toBe('https://shop.example/cb');
    expect(to.searchParams.get('state')).toBe('rp-state');
    expect(reasons()).toEqual(['account_disabled']);
  });

  it('tells the page when sign-up by this method is off', async () => {
    const off = refusal(
      new ForbiddenException({ error: 'signup_disabled', statusCode: 403 }),
      'signup_disabled',
    );
    const { to } = await roundTrip(make(async () => Promise.reject(off)));
    expect(to.searchParams.get('federation_error')).toBe('signup_disabled');
    expect(to.searchParams.get('client_id')).toBe('inite-shop');
    expect(reasons()).toEqual(['signup_disabled']);
  });

  it('an address conflict keeps its own code and the request', async () => {
    const { to } = await roundTrip(
      make(async () => Promise.reject(new FederationEmailConflictError('a@b.c'))),
    );
    expect(to.searchParams.get('federation_error')).toBe('email_conflict');
    expect(to.searchParams.get('client_id')).toBe('inite-shop');
    expect(reasons()).toEqual(['email_conflict']);
  });

  it('a callback in a browser that did not start the flow carries no request and reads no state', async () => {
    const controller = make(async () => Promise.reject(new Error('not reached')));
    const { req, to } = await roundTrip(controller, () => ({}));
    expect(req.session.userId).toBeUndefined();
    expect(to.toString()).toBe(`${LOGIN}/login?federation_error=federation_failed`);
    expect(reasons()).toEqual(['state_mismatch']);
  });
});
