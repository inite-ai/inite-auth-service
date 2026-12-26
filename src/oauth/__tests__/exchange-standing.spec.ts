import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { OAuthClient } from '@prisma/client';
import { REQUIRE_EMAIL_SINCE } from '../../auth/email-required';
import { cutSessions } from '../../auth/session/session-cutoff';
import { REQUIRE_VERIFIED_EMAIL } from '../../auth/verified-email';
import type { JwksService } from '../../common/jwks.service';
import type { RedisService } from '../../common/redis.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import type { PrismaService } from '../../prisma/prisma.service';
import { memoryRedis } from '../../revocation/__tests__/memory-redis.fixture';
import { RevocationFeedService } from '../../revocation/revocation-feed.service';
import { ExchangePartyService } from '../exchange-party.service';
import { OAuthM2mService } from '../oauth-m2m.service';

/**
 * RFC 8693: a token presented to the exchange is taken only while it still
 * stands. Its signature says it was good when signed; an exchange that asked
 * nothing more would turn a token every resource server refuses into a fresh
 * one. The subject and the actor are held to the same rules: the kind of
 * token, the state of the account, and whether its access was ended since.
 */
const SECRET = 'test-only-signing-secret-of-32-chars!';
const TYPE = 'urn:ietf:params:oauth:token-type:access_token';
const SINCE = '2026-12-01T00:00:00.000Z';
const CLIENT = 'brain-landing';
const NOW = Math.floor(Date.now() / 1000);

const base = { disabledAt: null, passwordHash: null, lockoutUntil: null, failedLoginCount: 0 };
const PEOPLE: Record<string, Record<string, unknown>> = {
  active: {
    ...base,
    email: 'a@example.com',
    emailVerified: true,
    createdAt: new Date('2026-01-01'),
  },
  disabled: { ...base, email: 'd@example.com', emailVerified: true, disabledAt: new Date() },
  unverified: { ...base, email: 'u@example.com', emailVerified: false, passwordHash: 'hash' },
  noAddress: {
    ...base,
    email: null,
    emailVerified: false,
    createdAt: new Date('2026-12-02T00:00:00Z'),
  },
  noAddressBefore: {
    ...base,
    email: null,
    emailVerified: false,
    createdAt: new Date('2026-11-01T00:00:00Z'),
  },
};
const did = (userId: string) => `did:x:${userId}`;

function build(env: Record<string, string> = {}) {
  const jwt = new JwtService({ secret: SECRET });
  const redis = memoryRedis();
  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        PEOPLE[where.id] ? { id: where.id, ...PEOPLE[where.id] } : null,
      ),
      findMany: jest.fn(async () => []),
    },
    oAuthClient: { findMany: jest.fn(async () => []) },
    oAuthIdentity: { findFirst: jest.fn(async () => null) },
  };
  const settings = fakeSettings({ [REQUIRE_EMAIL_SINCE]: SINCE, ...env });
  const feed = new RevocationFeedService(
    redis as unknown as RedisService,
    prisma as unknown as PrismaService,
    settings,
  );
  const m2m = new OAuthM2mService(
    jwt,
    { get: (_k: string, d?: string) => d ?? '' } as unknown as ConfigService,
    { isRs256Enabled: () => false } as unknown as JwksService,
    settings,
    prisma as unknown as PrismaService,
    undefined,
    new ExchangePartyService(
      prisma as unknown as PrismaService,
      settings,
      redis as unknown as RedisService,
      feed,
    ),
  );
  const exchanger = {
    clientId: CLIENT,
    allowedScopes: ['brain:read'],
    allowedAudiences: ['brain'],
  } as unknown as OAuthClient;
  /** A person's access token issued to the exchanging client, signed `ago` seconds back. */
  const person = (userId: string, claims: Record<string, unknown> = {}, ago = 0) =>
    jwt.sign(
      {
        sub: did(userId),
        userId,
        client_id: CLIENT,
        aud: CLIENT,
        scope: 'brain:read',
        iat: NOW - ago,
        ...claims,
      },
      { expiresIn: 600 },
    );
  const machine = (claims: Record<string, unknown> = {}) =>
    jwt.sign(
      {
        sub: CLIENT,
        client_id: CLIENT,
        token_use: 'client',
        scope: 'brain:read',
        iat: NOW,
        ...claims,
      },
      { expiresIn: 600 },
    );
  const exchange = (subjectToken: string, actorToken?: string) =>
    m2m.exchangeToken({
      client: exchanger,
      subjectToken,
      subjectTokenType: TYPE,
      actorToken,
    } as never);
  return { jwt, redis, feed, prisma, person, machine, exchange };
}

const refusedAs = (error: string) => ({ status: 400, response: { error } });
const ENDED = {
  status: 400,
  response: { error: 'invalid_grant', error_description: expect.stringContaining('was ended') },
};

describe('token exchange: a subject token that no longer stands', () => {
  it('is exchanged while nothing ended its access', async () => {
    const t = build();
    await expect(t.exchange(t.person('active', {}, 30))).resolves.toMatchObject({
      tokenType: 'Bearer',
    });
  });

  it('is refused once the account’s sessions were ended after it was signed', async () => {
    const t = build();
    const before = t.person('active', {}, 30);
    await cutSessions(t.redis, 'active', (NOW - 10) * 1000);
    await expect(t.exchange(before)).rejects.toMatchObject(ENDED);
    // The sign-in that follows is not behind the cutoff.
    await expect(t.exchange(t.person('active', {}, 5))).resolves.toBeDefined();
    await expect(t.exchange(t.person('active', {}, 10))).resolves.toBeDefined();
  });

  it('is refused when the revocation feed lists its subject behind it, as a resource server would refuse it', async () => {
    const t = build();
    const before = t.person('active', {}, 30);
    await t.feed.sessionsEnded(did('active'), (NOW - 10) * 1000);
    await expect(t.exchange(before)).rejects.toMatchObject(ENDED);
    await expect(t.exchange(t.person('active', {}, 10))).resolves.toBeDefined();
  });

  it('is refused after a replayed grant ended the account’s tokens, the ones of that second included', async () => {
    const t = build();
    await t.feed.tokensEnded(did('active'), (NOW - 10) * 1000);
    await expect(t.exchange(t.person('active', {}, 10))).rejects.toMatchObject(ENDED);
    await expect(t.exchange(t.person('active', {}, 9))).resolves.toBeDefined();
  });

  it('is refused when the client it was issued to was suspended since', async () => {
    const t = build();
    const viaShop = (ago: number) =>
      t.person('active', { client_id: 'inite-shop', aud: ['inite-shop', CLIENT] }, ago);
    await expect(t.exchange(viaShop(30))).resolves.toBeDefined();
    await t.feed.clientSuspended('inite-shop', (NOW - 10) * 1000);
    await expect(t.exchange(viaShop(30))).rejects.toMatchObject(ENDED);
  });

  it('is refused, not let through, while the store that says so cannot be read', async () => {
    const t = build();
    const token = t.person('active');
    t.redis.fail(true);
    await expect(t.exchange(token)).rejects.toMatchObject(ENDED);
    t.redis.fail(false);
    await expect(t.exchange(token)).resolves.toBeDefined();
  });

  it.each([
    ['a disabled account', 'disabled', 'invalid_grant'],
    ['an account that is gone', 'deleted', 'invalid_grant'],
    ['a password account whose address is not verified', 'unverified', 'access_denied'],
    ['an account created without an address', 'noAddress', 'access_denied'],
  ])('of %s is refused', async (_name, userId, error) => {
    const t = build();
    await expect(t.exchange(t.person(userId))).rejects.toMatchObject(refusedAs(error));
  });

  it('follows the e-mail rules as the issuer does: off, or an account older than the line, is exchanged', async () => {
    const off = build({
      [REQUIRE_VERIFIED_EMAIL]: 'false',
      SIGNUP_REQUIRE_EMAIL_FOR_TOKENS: 'false',
    });
    await expect(off.exchange(off.person('unverified'))).resolves.toBeDefined();
    await expect(off.exchange(off.person('noAddress'))).resolves.toBeDefined();
    const on = build();
    await expect(on.exchange(on.person('noAddressBefore'))).resolves.toBeDefined();
  });

  it('a client’s own token is refused once the client was suspended after it was signed', async () => {
    const t = build();
    await expect(t.exchange(t.machine())).resolves.toBeDefined();
    await t.feed.clientSuspended(CLIENT, NOW * 1000);
    await expect(t.exchange(t.machine())).rejects.toMatchObject(ENDED);
  });
});

describe('token exchange: the actor token is held to the subject’s rules', () => {
  it('the caller’s own client token, or a person’s token issued to the caller, is an actor', async () => {
    const t = build();
    await expect(t.exchange(t.person('active'), t.machine())).resolves.toBeDefined();
    const out = await t.exchange(t.person('active'), t.person('active', { sub: 'did:x:agent' }));
    expect(t.jwt.decode<{ act: unknown }>(out.accessToken).act).toEqual({
      sub: 'did:x:agent',
      client_id: CLIENT,
    });
  });

  it.each([
    ['a token that came out of an exchange', { token_use: 'exchange', act: { sub: CLIENT } }],
    ['Auth’s own session token', { token_use: 'session' }],
    ['a token with no person that is not a client token', { userId: undefined }],
    [
      'a client token that already carries an actor',
      { userId: undefined, token_use: 'client', act: { sub: 'x' } },
    ],
    [
      'a token issued to another client that only names the caller in aud',
      { client_id: 'inite-shop', aud: ['inite-shop', CLIENT] },
    ],
  ])('%s is not an actor', async (_name, claims) => {
    const t = build();
    await expect(t.exchange(t.person('active'), t.person('active', claims))).rejects.toMatchObject(
      refusedAs('invalid_grant'),
    );
  });

  it('an exchanged token cannot name itself as the actor of the next exchange', async () => {
    const t = build();
    const first = await t.exchange(t.person('active'));
    await expect(t.exchange(t.person('active'), first.accessToken)).rejects.toMatchObject(
      refusedAs('invalid_grant'),
    );
  });

  it.each([
    ['a disabled account', 'disabled', 'invalid_grant'],
    ['an account that is gone', 'deleted', 'invalid_grant'],
    ['a password account whose address is not verified', 'unverified', 'access_denied'],
    ['an account created without an address', 'noAddress', 'access_denied'],
  ])('an actor token of %s is refused', async (_name, userId, error) => {
    const t = build();
    await expect(t.exchange(t.person('active'), t.person(userId))).rejects.toMatchObject(
      refusedAs(error),
    );
  });

  it('an actor token signed before its account’s sessions were ended is refused', async () => {
    const t = build();
    const actor = t.person('noAddressBefore', {}, 30);
    await expect(t.exchange(t.person('active'), actor)).resolves.toBeDefined();
    await cutSessions(t.redis, 'noAddressBefore', (NOW - 10) * 1000);
    await expect(t.exchange(t.person('active'), actor)).rejects.toMatchObject({
      response: {
        error: 'invalid_grant',
        error_description: expect.stringContaining('actor_token'),
      },
    });
  });

  it('the caller’s own client token is refused as an actor once the client was suspended after it', async () => {
    const t = build();
    await t.feed.clientSuspended(CLIENT, NOW * 1000);
    await expect(
      t.exchange(t.person('active', { client_id: 'inite-shop', aud: [CLIENT] }), t.machine()),
    ).rejects.toMatchObject(ENDED);
  });
});
