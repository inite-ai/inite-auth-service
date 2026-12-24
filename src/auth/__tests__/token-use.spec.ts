import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtStrategy } from '../strategies/jwt.strategy';
import type { AuthService } from '../auth.service';
import type { JwksService } from '../../common/jwks.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { firstPartyToken } from '../first-party-token';
import { assertTokenAcceptedHere, TOKEN_USE_SINCE_KEY, withinLegacyGrace } from '../token-use';
import { requirePersonId } from '../require-person';
import type { AuthenticatedUser } from '../authenticated-user';
import { OAuthSessionController } from '../../oauth/oauth-session.controller';
import { SessionController } from '../../session/session.controller';
import { IdentityController } from '../../identity/identity.controller';
import { PasskeyController } from '../passkey.controller';
import { isResourceAllowed } from '../../oauth/resource-registry';

/** A request under the Bearer scheme, as the strategy receives it. */
const BEARER = { headers: { authorization: 'Bearer t' } } as never;

/**
 * Every token is signed with the one key and issuer, so the
 * verifier must read what a token was made FOR. The property guarded here:
 * only Auth's own first-party token is a sign-in at Auth's own endpoints; an
 * access token issued to a client for another audience is not, whoever the
 * account is; a machine is one by a positive mark, never by a missing field.
 */
const ISSUER = 'https://auth.example';
const operator = { id: 'u1', did: 'did:x:u1', email: 'op@x', metadata: { isSuperadmin: true } };
const config = {
  get: (k: string, d?: string) =>
    ({ JWT_SECRET: 'test-only-secret', JWT_ISSUER: ISSUER, NODE_ENV: 'test' } as Record<string, string>)[k] ?? d,
} as unknown as ConfigService;
const clients: Record<string, { active: boolean; firstParty: boolean }> = {
  'inite-rent': { active: true, firstParty: true },
  'partner-app': { active: true, firstParty: false },
  'retired-app': { active: false, firstParty: true },
  dcr_0123456789abcdef: { active: true, firstParty: true },
};
const prisma = {
  oAuthClient: { findUnique: async ({ where }: { where: { clientId: string } }) => clients[where.clientId] ?? null },
};
const strategy = (since?: string) =>
  new JwtStrategy(
    { validateUser: async () => operator } as unknown as AuthService,
    config,
    {} as JwksService,
    fakeSettings(since ? { [TOKEN_USE_SINCE_KEY]: since } : {}),
    prisma as never,
  );
const now = Math.floor(Date.now() / 1000);
const session = { sub: operator.did, userId: 'u1', aud: ISSUER, token_use: 'session', iat: now };
const access = (client_id: string, aud: string | string[]) => ({
  sub: operator.did,
  userId: 'u1',
  client_id,
  aud,
  scope: 'openid admin',
  roles: ['superadmin'],
  platform_role: 'superadmin',
  iat: now,
});

describe('the first-party token says what it is for', () => {
  it('carries aud = the issuer and token_use = session', () => {
    const { payload } = firstPartyToken(undefined, { ...operator, emailVerified: true, name: null }, { audience: ISSUER });
    expect(payload).toMatchObject({ aud: ISSUER, token_use: 'session', userId: 'u1' });
    expect(payload.client_id).toBeUndefined();
  });
});

describe('JwtStrategy tells the tokens apart', () => {
  it('Auth’s own token is a session principal', async () => {
    await expect(strategy().validate(BEARER, session)).resolves.toMatchObject({ kind: 'user', tokenUse: 'session' });
  });

  it.each([
    ['for another issuer’s audience', { ...session, aud: 'https://other.example' }],
    ['carrying a client_id', { ...session, client_id: 'inite-rent' }],
    ['with an unknown token_use', { ...session, token_use: 'access' }],
  ])('a token marked session but %s: 401', async (_w, claims) => {
    await expect(strategy().validate(BEARER, claims)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([
    ['a product (aud = the product)', access('inite-rent', 'inite-rent')],
    ['a self-registered client for a resource', access('dcr_0123456789abcdef', 'https://brain.example/mcp')],
    ['a self-registered client naming this issuer', access('dcr_0123456789abcdef', ISSUER)],
    ['a third-party client naming this issuer', access('partner-app', ISSUER)],
    ['a deactivated first-party client naming this issuer', access('retired-app', ISSUER)],
    ['an agent acting for the person (act)', { ...access('inite-rent', ISSUER), act: { sub: 'did:agent' } }],
  ])('an access token issued to %s is an access token, not for this server', async (_w, claims) => {
    await expect(strategy().validate(BEARER, claims)).resolves.toMatchObject({
      kind: 'user',
      tokenUse: 'access',
      authResource: false,
    });
  });

  it('an access token a first-party client asked for with resource=<issuer> is marked so', async () => {
    await expect(strategy().validate(BEARER, access('inite-rent', ['inite-rent', ISSUER]))).resolves.toMatchObject({
      tokenUse: 'access',
      authResource: true,
    });
  });

  it.each([
    ['an ID token', { sub: operator.did, aud: 'inite-rent', email: 'op@x', nonce: 'n' }],
    ['a logout token', { sub: operator.did, aud: 'inite-rent', events: {}, jti: 'j', sid: 's' }],
    ['an exchanged token', { sub: operator.did, client_id: 'bff', act: { sub: 'bff' }, token_use: 'exchange', scope: 'admin' }],
    ['an unmarked token with a client and no person', { sub: 'svc', client_id: 'svc', scope: 'admin' }],
  ])('%s is no credential here: 401, not a machine', async (_w, claims) => {
    await expect(strategy().validate(BEARER, claims as never)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('a client_credentials token is a machine by its mark, and names its client, not its audience', async () => {
    await expect(
      strategy().validate(BEARER, { sub: 'co_1', client_id: 'svc', aud: 'brain', token_use: 'client', scope: 'brain:read' }),
    ).resolves.toMatchObject({ kind: 'machine', clientId: 'svc', delegated: false });
  });
});

describe('tokens signed before the upgrade', () => {
  const upgrade = new Date('2026-12-24T12:00:00Z').getTime();
  const iso = new Date(upgrade).toISOString();
  const at = (ms: number) => Math.floor(ms / 1000);

  it('are read by their old shape only if signed before the upgrade, and only for two hours', () => {
    expect(withinLegacyGrace(iso, at(upgrade - 60_000), upgrade + 60_000)).toBe(true);
    expect(withinLegacyGrace(iso, at(upgrade + 10 * 60_000), upgrade + 30 * 60_000)).toBe(true);
    // Signed after the roll-out slack: never.
    expect(withinLegacyGrace(iso, at(upgrade + 16 * 60_000), upgrade + 30 * 60_000)).toBe(false);
    // Two hours on: never, whenever it was signed.
    expect(withinLegacyGrace(iso, at(upgrade - 60_000), upgrade + 2 * 3600_000 + 1)).toBe(false);
    // No stamp, a bad stamp or no iat: no grace.
    expect(withinLegacyGrace(undefined, at(upgrade))).toBe(false);
    expect(withinLegacyGrace('soon', at(upgrade), upgrade)).toBe(false);
    expect(withinLegacyGrace(iso, undefined, upgrade)).toBe(false);
  });

  it('an unmarked first-party token passes inside the grace and not without it', async () => {
    const legacy = { sub: operator.did, userId: 'u1', iat: now - 60 };
    const since = new Date().toISOString();
    await expect(strategy(since).validate(BEARER, legacy)).resolves.toMatchObject({ tokenUse: 'session' });
    await expect(strategy().validate(BEARER, legacy)).rejects.toBeInstanceOf(UnauthorizedException);
    const longAgo = new Date(Date.now() - 3 * 3600_000).toISOString();
    await expect(strategy(longAgo).validate(BEARER, legacy)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('the grace never covers an access token: it has an audience and a client', async () => {
    const since = new Date().toISOString();
    await expect(strategy(since).validate(BEARER, access('inite-rent', 'inite-rent'))).resolves.toMatchObject({
      tokenUse: 'access',
    });
  });
});

describe('which routes take which token', () => {
  const ctx = (ctrl: { prototype: object }, handler: string): ExecutionContext =>
    ({
      getHandler: () => (ctrl.prototype as Record<string, unknown>)[handler],
      getClass: () => ctrl,
    }) as unknown as ExecutionContext;
  const user = (extra: Partial<AuthenticatedUser>) =>
    ({ kind: 'user', userId: 'u1', tokenUse: 'access', ...extra }) as AuthenticatedUser;
  const machine = { kind: 'machine', clientId: 'svc', scope: new Set(['admin']) } as unknown as AuthenticatedUser;
  const check = (c: ExecutionContext, u: AuthenticatedUser, machines = false) => () =>
    assertTokenAcceptedHere(c, u, { machines });

  const OWN: Array<[string, { prototype: object }, string]> = [
    ['POST /oauth/create-code', OAuthSessionController, 'createCode'],
    ['GET /oauth/consents', OAuthSessionController, 'listConsents'],
    ['DELETE /oauth/consents/:clientId', OAuthSessionController, 'revokeConsent'],
    ['POST /auth/passkey/registration/options', PasskeyController, 'generateRegistrationOptions'],
    ['GET /auth/identity/wallets (anything unmarked)', IdentityController, 'getWallets'],
  ];
  const SELF_SERVICE: Array<[string, { prototype: object }, string]> = [
    ['GET /auth/identity/me', IdentityController, 'getMe'],
    ['GET /auth/session/active', SessionController, 'getActiveSessions'],
    ['DELETE /auth/session/:id', SessionController, 'revokeSession'],
    ['GET /auth/passkey/list', PasskeyController, 'listPasskeys'],
  ];

  it.each(OWN)('%s: the session token only', (_n, ctrl, handler) => {
    const c = ctx(ctrl, handler);
    expect(check(c, user({ tokenUse: 'session' }))).not.toThrow();
    expect(check(c, user({ authResource: false }))).toThrow(UnauthorizedException);
    expect(check(c, user({ authResource: true }))).toThrow(UnauthorizedException);
    expect(check(c, machine)).toThrow(UnauthorizedException);
  });

  it.each(SELF_SERVICE)('%s: also a first-party token for this server, nobody else’s', (_n, ctrl, handler) => {
    const c = ctx(ctrl, handler);
    expect((ctrl.prototype as Record<string, unknown>)[handler]).toBeInstanceOf(Function);
    expect(check(c, user({ tokenUse: 'session' }))).not.toThrow();
    expect(check(c, user({ authResource: true }))).not.toThrow();
    expect(check(c, user({ authResource: false }))).toThrow(UnauthorizedException);
    expect(check(c, machine)).toThrow(UnauthorizedException);
  });

  it('GET /oauth/userinfo keeps OIDC semantics: any access token of a person', () => {
    const c = ctx(OAuthSessionController, 'userinfo');
    expect(check(c, user({ authResource: false }))).not.toThrow();
    expect(check(c, machine)).toThrow(UnauthorizedException);
  });

  it('a machine passes only a guard that says it takes machines', () => {
    const c = ctx(OAuthSessionController, 'createCode');
    expect(check(c, machine, true)).not.toThrow();
    expect(check(c, machine, false)).toThrow(UnauthorizedException);
  });
});

describe('a token for this server is asked for by name', () => {
  const own = { clientId: 'inite-rent', redirectUris: ['https://rent.example/cb'] };
  it('only a provisioned client with the issuer on its allow-list gets resource=<issuer>', () => {
    process.env.JWT_ISSUER = ISSUER;
    try {
      expect(isResourceAllowed({ ...own, allowedAudiences: ['inite-rent', ISSUER] }, ISSUER)).toBe(true);
      expect(isResourceAllowed({ ...own, allowedAudiences: [] }, ISSUER)).toBe(false);
      expect(isResourceAllowed({ ...own, allowedAudiences: ['inite-rent'] }, ISSUER)).toBe(false);
      expect(isResourceAllowed({ ...own, allowedAudiences: [] }, `${ISSUER}/v1/admin`)).toBe(false);
      // Never a self-registered client, whatever its row says.
      const dcr = { clientId: 'dcr_0123456789abcdef', allowedAudiences: [ISSUER] };
      expect(isResourceAllowed(dcr, ISSUER)).toBe(false);
      expect(isResourceAllowed({ clientId: 'https://app.example/client.json', allowedAudiences: [ISSUER] }, ISSUER)).toBe(false);
    } finally {
      delete process.env.JWT_ISSUER;
    }
  });
});

describe('the consent endpoints need a person', () => {
  it.each([
    ['a machine principal', { kind: 'machine', clientId: 'svc', scope: new Set() }],
    ['a principal with no user id', { kind: 'user' }],
    ['an empty user id', { userId: '' }],
    ['nothing', undefined],
  ])('requirePersonId refuses %s', (_w, principal) => {
    expect(() => requirePersonId(principal)).toThrow(UnauthorizedException);
  });

  it('takes a session principal and a person’s token principal', () => {
    expect(requirePersonId({ userId: 'u1' })).toBe('u1');
    expect(requirePersonId({ kind: 'user', userId: 'u1' })).toBe('u1');
  });

  it('with a machine principal no consent query runs at all', async () => {
    const consent = { list: jest.fn(), revoke: jest.fn(), isRequired: jest.fn(), record: jest.fn() };
    const agents = { list: jest.fn(), revoke: jest.fn() };
    const none = {} as never;
    const controller = new OAuthSessionController(
      none, none, none, none, none, none, none, none, consent as never, agents as never,
    );
    const req = { user: { kind: 'machine', clientId: 'svc', scope: new Set() } } as never;
    await expect(controller.listConsents(req)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.revokeConsent(req, 'inite-shop')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.consentCheck(req, 'inite-shop')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.createCode(req, { clientId: 'inite-shop' } as never)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    for (const fn of [...Object.values(consent), ...Object.values(agents)]) expect(fn).not.toHaveBeenCalled();
  });
});
