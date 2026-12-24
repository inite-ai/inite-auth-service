import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { OAuthClient } from '@prisma/client';
import { OAuthM2mService } from '../oauth-m2m.service';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import type { JwksService } from '../../common/jwks.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { FieldCrypto } from '../../common/field-crypto';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { fakeStore, fixtureUser } from './refresh-store.fixture';
import { absoluteLifetimeSeconds } from '../refresh-lifetime';

/**
 * Two grants that renewed themselves without end:
 *  - RFC 8693 exchange: the output was a valid input, lived a fresh five
 *    minutes whatever was left of its subject, and any token this server
 *    signed for anyone was a valid subject;
 *  - refresh: each rotation gave another seven days with no ceiling counted
 *    from the sign-in.
 */
const SECRET = 'test-only-signing-secret-of-32-chars!';
const TYPE = 'urn:ietf:params:oauth:token-type:access_token';
const DAY = 86400_000;

describe('token exchange is bounded by its subject', () => {
  const jwt = new JwtService({ secret: SECRET });
  const users = new Set(['u2']);
  const prisma = {
    user: { findUnique: async ({ where }: { where: { id: string } }) => (users.has(where.id) ? { id: where.id } : null) },
  };
  const m2m = new OAuthM2mService(
    jwt,
    { get: (_k: string, d?: string) => d ?? '' } as unknown as ConfigService,
    { isRs256Enabled: () => false } as unknown as JwksService,
    fakeSettings({}),
    prisma as unknown as PrismaService,
  );
  const exchanger = {
    clientId: 'brain-landing',
    allowedScopes: ['brain:read'],
    allowedAudiences: ['brain'],
  } as unknown as OAuthClient;
  const subject = (claims: Record<string, unknown> = {}, expiresIn = 600) =>
    jwt.sign(
      { sub: 'did:x:u2', userId: 'u2', client_id: 'brain-landing', aud: 'brain-landing', scope: 'brain:read', ...claims },
      { expiresIn },
    );
  const exchange = (subjectToken: string, actorToken?: string) =>
    m2m.exchangeToken({ client: exchanger, subjectToken, subjectTokenType: TYPE, actorToken } as never);
  const refused = { response: { error: 'invalid_grant' } };

  it('a person’s token issued to the exchanging client is exchanged, and marked as an exchange', async () => {
    const out = jwt.decode<Record<string, unknown>>((await exchange(subject())).accessToken);
    expect(out).toMatchObject({ sub: 'did:x:u2', aud: 'brain', token_use: 'exchange', act: { sub: 'brain-landing' } });
  });

  it('the exchanged token never outlives its subject', async () => {
    const out = await exchange(subject({}, 20));
    const claims = jwt.decode<{ exp: number; iat: number }>(out.accessToken);
    expect(out.expiresIn).toBeLessThanOrEqual(20);
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(20);
  });

  it('an exchanged token is not exchanged again', async () => {
    const first = await exchange(subject());
    await expect(exchange(first.accessToken)).rejects.toMatchObject(refused);
  });

  it.each([
    ['issued to another client for another audience', { client_id: 'inite-shop', aud: 'inite-shop' }],
    ['Auth’s own session token', { client_id: undefined, aud: 'http://localhost:3002', token_use: 'session' }],
    ['of a person whose account is gone', { userId: 'u-deleted' }],
    ['another client’s client_credentials token', { userId: undefined, client_id: 'inite-shop', token_use: 'client' }],
    ['an ID token (no person id, no mark)', { userId: undefined, client_id: undefined, nonce: 'n' }],
  ])('a subject %s is refused', async (_w, claims) => {
    await expect(exchange(subject(claims))).rejects.toMatchObject(refused);
  });

  it('a subject naming the exchanging client in aud is accepted', async () => {
    await expect(exchange(subject({ client_id: 'inite-shop', aud: ['inite-shop', 'brain-landing'] }))).resolves.toBeDefined();
  });

  it('an actor token must be the caller’s own', async () => {
    const stranger = jwt.sign({ sub: 'did:x:someone', userId: 'u9', client_id: 'inite-shop' }, { expiresIn: 60 });
    await expect(exchange(subject(), stranger)).rejects.toMatchObject(refused);
    const own = jwt.sign({ sub: 'brain-landing', client_id: 'brain-landing', token_use: 'client' }, { expiresIn: 60 });
    await expect(exchange(subject(), own)).resolves.toBeDefined();
  });
});

describe('a refresh-token family ends by age', () => {
  let store: ReturnType<typeof fakeStore>;
  let issuer: OAuthTokenIssuerService;
  const build = (env: Record<string, string> = {}) => {
    store = fakeStore();
    issuer = new OAuthTokenIssuerService(
      store as unknown as PrismaService,
      new JwtService({ secret: SECRET }),
      { get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')) } as unknown as ConfigService,
      fakeSettings(env),
      undefined,
      undefined,
      undefined,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      FieldCrypto.fromEnv('test-only-field-encryption-key'),
    );
  };
  beforeEach(() => build());
  const signIn = async (clientId: string) =>
    (await issuer.generateTokens({ user: fixtureUser, clientId, scope: 'openid' })).refreshToken;
  const age = (days: number) => {
    for (const r of store.rows as unknown as Array<{ familyStartedAt: Date; revoked: boolean }>) {
      if (!r.revoked) r.familyStartedAt = new Date(Date.now() - days * DAY);
    }
  };
  const client = (clientId: string, firstParty: boolean) =>
    ({ clientId, firstParty, isPublic: false, allowedScopes: ['openid'] }) as never;
  const dead = { response: { error: 'invalid_grant' } };

  it('defaults: 90 days for the deployment’s own applications, 30 for everyone else and every self-registered client', () => {
    const s = fakeSettings({});
    expect(absoluteLifetimeSeconds(s, { clientId: 'inite-rent', firstParty: true })).toBe(90 * 86400);
    expect(absoluteLifetimeSeconds(s, { clientId: 'partner', firstParty: false })).toBe(30 * 86400);
    expect(absoluteLifetimeSeconds(s, { clientId: 'dcr_0123456789abcdef', firstParty: true })).toBe(30 * 86400);
    expect(absoluteLifetimeSeconds(s, undefined)).toBe(30 * 86400);
    expect(absoluteLifetimeSeconds(fakeSettings({ REFRESH_ABSOLUTE_LIFETIME: '7d' }), { clientId: 'a', firstParty: true })).toBe(7 * 86400);
  });

  it('the first token starts the family, and every rotation keeps the start', async () => {
    const first = await signIn('inite-rent');
    const started = (store.rows[0] as unknown as { familyStartedAt: Date }).familyStartedAt;
    expect(started).toBeInstanceOf(Date);
    age(10);
    const tenDaysAgo = (store.rows[0] as unknown as { familyStartedAt: Date }).familyStartedAt;
    await issuer.refreshAccessToken(first, 'inite-rent', client('inite-rent', true));
    const child = (store.rows as unknown as Array<{ familyStartedAt: Date; revoked: boolean }>).find((r) => !r.revoked)!;
    expect(child.familyStartedAt.getTime()).toBe(tenDaysAgo.getTime());
  });

  it('a third-party family is refused past 30 days, a first-party one past 90, and the token is spent', async () => {
    const third = await signIn('partner');
    age(31);
    await expect(issuer.refreshAccessToken(third, 'partner', client('partner', false))).rejects.toMatchObject(dead);
    expect(store.rows.filter((r) => !r.revoked)).toHaveLength(0);

    build();
    const own = await signIn('inite-rent');
    age(31);
    const next = await issuer.refreshAccessToken(own, 'inite-rent', client('inite-rent', true));
    age(91);
    await expect(
      issuer.refreshAccessToken(next.refreshToken, 'inite-rent', client('inite-rent', true)),
    ).rejects.toMatchObject(dead);
  });

  it('a rotated token never expires later than its family ends', async () => {
    const token = await signIn('partner');
    age(28);
    await issuer.refreshAccessToken(token, 'partner', client('partner', false));
    const child = (store.rows as unknown as Array<{ expiresAt: Date; revoked: boolean }>).find((r) => !r.revoked)!;
    expect(child.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 2 * DAY + 1000);
  });
});
