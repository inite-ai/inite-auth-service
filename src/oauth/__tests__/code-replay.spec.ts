import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { RedisService } from '../../common/redis.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import type { PrismaService } from '../../prisma/prisma.service';
import { memoryRedis } from '../../revocation/__tests__/memory-redis.fixture';
import { revocationHash } from '../../revocation/revocation-feed';
import { RevocationFeedService } from '../../revocation/revocation-feed.service';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { OAuthService } from '../oauth.service';
import { PkceService } from '../pkce.service';
import { fakeStore, fixtureUser } from './refresh-store.fixture';

/**
 * RFC 6749 §4.1.2 and RFC 9700 §2.1.1: a code is redeemed once, and a second
 * presentation ends what the first one issued. The refresh tokens are rows
 * and are revoked; the access tokens are signed and cannot be recalled, so
 * they are ended where the resource servers look: the revocation feed.
 */
const SECRET = 'test-only-signing-secret-of-32-chars!';
const CLIENT = 'app';
const REDIRECT = 'https://app.example/cb';

function build() {
  const store = fakeStore();
  const codes: Array<Record<string, unknown>> = [];
  const hit = (where: Record<string, unknown>) =>
    codes.filter((c) =>
      Object.entries(where).every(([k, v]) =>
        v !== null && typeof v === 'object' && 'gt' in v
          ? (c[k] as Date) > (v as { gt: Date }).gt
          : c[k] === v,
      ),
    );
  const tick = () => new Promise((r) => setImmediate(r));
  const authorizationCode = {
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
      const rows = hit(where);
      rows.forEach((c) => Object.assign(c, data));
      await tick();
      return { count: rows.length };
    },
    findUnique: async ({ where }: { where: { code: string } }) => {
      await tick();
      const row = codes.find((c) => c.code === where.code);
      return row ? { ...row, user: fixtureUser } : null;
    },
  };
  const prisma = {
    ...store,
    authorizationCode,
    membership: { findMany: async () => [] },
    oAuthIdentity: { findFirst: async () => null },
    oAuthClient: {
      findUnique: async () => ({ companyId: null, name: 'App' }),
      findMany: async () => [],
    },
    user: { ...store.user, findMany: async () => [] },
  };
  const settings = fakeSettings({});
  const redis = memoryRedis();
  const feed = new RevocationFeedService(
    redis as unknown as RedisService,
    prisma as unknown as PrismaService,
    settings,
  );
  const tokensEnded = jest.spyOn(feed, 'tokensEnded');
  const jwt = new JwtService({ secret: SECRET });
  const config = {
    get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')),
  } as unknown as ConfigService;
  const issuer = new OAuthTokenIssuerService(
    prisma as unknown as PrismaService,
    jwt,
    config,
    settings,
    undefined,
    undefined,
    undefined,
    { record: jest.fn().mockResolvedValue(undefined) } as never,
  );
  const oauth = new OAuthService(
    prisma as unknown as PrismaService,
    config,
    new PkceService(),
    {} as never,
    { sendOAuthConsentGranted: jest.fn(async () => undefined) } as never,
    issuer,
    { parse: () => undefined } as never,
    undefined,
    settings,
    undefined,
    feed,
  );
  const issueCode = (code: string, over: Record<string, unknown> = {}) =>
    codes.push({
      code,
      userId: fixtureUser.id,
      clientId: CLIENT,
      redirectUri: REDIRECT,
      scope: 'openid offline_access',
      used: false,
      expiresAt: new Date(Date.now() + 60_000),
      codeChallenge: null,
      codeChallengeMethod: null,
      resource: null,
      companyId: null,
      nonce: null,
      amr: [],
      acrValues: null,
      passkeyAuthAt: null,
      authorizationDetails: null,
      ...over,
    });
  const redeem = (code: string) =>
    oauth.exchangeAuthorizationCode({ code, clientId: CLIENT, redirectUri: REDIRECT });
  const live = () => store.rows.filter((r) => !r.revoked);
  /** What a resource server does with an access token and the feed (packages/resource). */
  const refusedByFeed = async (accessToken: string) => {
    const { iat, sub } = jwt.decode<{ iat: number; sub: string }>(accessToken);
    const entry = (await feed.read()).entries.find((e) => e.h === revocationHash('sub', sub));
    return !!entry && iat < entry.nbf;
  };
  return { store, codes, feed, tokensEnded, issueCode, redeem, live, refusedByFeed };
}

const REFUSED = { status: 400, message: 'Invalid or expired authorization code' };

describe('an authorization code presented twice', () => {
  it('redeemed once: tokens, one refresh token, nothing in the feed', async () => {
    const t = build();
    t.issueCode('c1');
    const tokens = await t.redeem('c1');
    expect(tokens.accessToken).toBeTruthy();
    expect(t.live()).toHaveLength(1);
    expect(t.tokensEnded).not.toHaveBeenCalled();
    expect((await t.feed.read()).entries).toEqual([]);
    expect(await t.refusedByFeed(tokens.accessToken)).toBe(false);
  });

  it('the second presentation is refused, revokes the refresh tokens and lists the access token in the feed', async () => {
    const t = build();
    t.issueCode('c1');
    const first = await t.redeem('c1');
    await expect(t.redeem('c1')).rejects.toMatchObject(REFUSED);

    expect(t.live()).toHaveLength(0);
    expect(t.tokensEnded).toHaveBeenCalledTimes(1);
    expect(t.tokensEnded).toHaveBeenCalledWith(fixtureUser.did);
    const { entries } = await t.feed.read();
    expect(entries).toEqual([
      {
        k: 'sub',
        h: revocationHash('sub', fixtureUser.did as string),
        nbf: expect.any(Number),
        reason: 'sessions_ended',
      },
    ]);
    expect(await t.refusedByFeed(first.accessToken)).toBe(true);
    expect(JSON.stringify(entries)).not.toContain(fixtureUser.did);
  });

  it('every later presentation is refused the same way', async () => {
    const t = build();
    t.issueCode('c1');
    await t.redeem('c1');
    for (let i = 0; i < 3; i++) await expect(t.redeem('c1')).rejects.toMatchObject(REFUSED);
    expect(t.live()).toHaveLength(0);
  });

  it('two redemptions at once: at most one is answered, and no token of either works afterwards', async () => {
    for (let round = 0; round < 20; round++) {
      const t = build();
      t.issueCode('c1');
      const answers = await Promise.allSettled([t.redeem('c1'), t.redeem('c1')]);
      const issued = answers.filter((a) => a.status === 'fulfilled');
      expect(issued.length).toBeLessThanOrEqual(1);
      for (const a of answers) {
        if (a.status === 'rejected') expect(a.reason).toMatchObject(REFUSED);
      }
      expect(t.codes[0]?.used).toBe(true);
      expect(t.live()).toHaveLength(0);
      expect(t.tokensEnded).toHaveBeenCalledWith(fixtureUser.did);
      for (const a of issued) {
        const { accessToken } = (a as PromiseFulfilledResult<{ accessToken: string }>).value;
        expect(await t.refusedByFeed(accessToken)).toBe(true);
      }
    }
  });

  it('five at once: the code is claimed once, and nothing issued for it is left standing', async () => {
    const t = build();
    t.issueCode('c1');
    const answers = await Promise.allSettled(Array.from({ length: 5 }, () => t.redeem('c1')));
    expect(answers.filter((a) => a.status === 'fulfilled').length).toBeLessThanOrEqual(1);
    expect(t.store.rows.length).toBeLessThanOrEqual(1);
    expect(t.live()).toHaveLength(0);
  });

  it('a redemption that finds its code presented again while it was issuing ends its own tokens and is refused', async () => {
    const t = build();
    t.issueCode('c1');
    const [winner, loser] = await Promise.allSettled([t.redeem('c1'), t.redeem('c1')]);
    expect(loser).toMatchObject({ status: 'rejected', reason: REFUSED });
    expect(winner).toMatchObject({ status: 'rejected', reason: REFUSED });
    expect(t.store.rows).toHaveLength(1);
    expect(t.live()).toHaveLength(0);
  });

  it('a code that is unknown, expired, or another client’s touches nobody’s tokens', async () => {
    const t = build();
    t.issueCode('good');
    const tokens = await t.redeem('good');
    t.issueCode('old', { expiresAt: new Date(Date.now() - 1000) });
    t.issueCode('theirs', { clientId: 'other' });
    for (const code of ['nobody', 'old', 'theirs']) {
      await expect(t.redeem(code)).rejects.toMatchObject(REFUSED);
    }
    expect(t.live()).toHaveLength(1);
    expect(t.tokensEnded).not.toHaveBeenCalled();
    expect(await t.refusedByFeed(tokens.accessToken)).toBe(false);
  });

  it('the feed out of reach: the code is still refused and the refresh tokens still revoked', async () => {
    const t = build();
    t.issueCode('c1');
    await t.redeem('c1');
    t.tokensEnded.mockResolvedValueOnce(false);
    await expect(t.redeem('c1')).rejects.toMatchObject(REFUSED);
    expect(t.live()).toHaveLength(0);
  });
});
