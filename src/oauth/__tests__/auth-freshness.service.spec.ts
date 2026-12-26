import { Test } from '@nestjs/testing';
import { AuthFreshnessService, FRESHNESS_DEMAND_TTL_SECONDS } from '../auth-freshness.service';
import { maxAgeParam, maxAgeSeconds } from '../max-age';
import { OAuthModule } from '../oauth.module';
import { OAuthService } from '../oauth.service';

/**
 * OIDC Core §3.1.2.1 `prompt=login` and `max_age`, kept by the server under
 * the client and the PKCE challenge: a request that leaves the parameters
 * out on a later hop is held to what the first one asked.
 */
function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string, _ttl: number) => void store.set(k, v)),
  };
}

const T0 = Date.parse('2026-03-01T10:00:00.000Z');
const REQUEST = { clientId: 'rp', codeChallenge: 'challenge-1' };

function setup() {
  const redis = fakeRedis();
  return { redis, freshness: new AuthFreshnessService(redis as never) };
}

describe('how recent a sign-in an authorization request demands', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(T0));
  afterEach(() => jest.useRealTimers());

  it('asks nothing of a request that sent neither prompt=login nor max_age, and keeps nothing', async () => {
    const { freshness, redis } = setup();
    expect(await freshness.demand(REQUEST, T0 - 86_400_000)).toBe(true);
    expect(await freshness.demand(REQUEST, undefined)).toBe(true);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('max_age: a session older than it is stale, one within it is fresh', async () => {
    const { freshness } = setup();
    expect(await freshness.demand({ ...REQUEST, maxAge: 300 }, T0 - 301_000)).toBe(false);
    expect(await freshness.demand({ ...REQUEST, maxAge: 300 }, T0 - 300_000)).toBe(true);
  });

  it('max_age: a session with no known authentication time is stale', async () => {
    const { freshness } = setup();
    expect(await freshness.demand({ ...REQUEST, maxAge: 300 }, undefined)).toBe(false);
  });

  it('max_age stays in force for the same challenge when a later hop leaves it out', async () => {
    const { freshness } = setup();
    await freshness.demand({ ...REQUEST, maxAge: 300 }, T0 - 1000);
    expect(await freshness.isFresh(REQUEST, T0 - 301_000)).toBe(false);
    expect(await freshness.isFresh(REQUEST, T0 - 1000)).toBe(true);
    // Another challenge is another request.
    expect(await freshness.isFresh({ ...REQUEST, codeChallenge: 'other' }, T0 - 301_000)).toBe(
      true,
    );
  });

  it('a sign-in made after the request arrived meets a max_age it has since outlived', async () => {
    const { freshness } = setup();
    expect(await freshness.demand({ ...REQUEST, maxAge: 2 }, T0 - 60_000)).toBe(false);

    // The person signs in, and reaches the next step ten seconds later.
    jest.setSystemTime(T0 + 15_000);
    expect(await freshness.demand({ ...REQUEST, maxAge: 2 }, T0 + 5000)).toBe(true);
    expect(await freshness.isFresh(REQUEST, T0 + 5000)).toBe(true);
    // The session from before the request is as stale as it was.
    expect(await freshness.isFresh(REQUEST, T0 - 60_000)).toBe(false);
    // With nothing on record there is no arrival to be later than.
    expect(
      await freshness.isFresh({ clientId: 'rp', codeChallenge: 'unseen', maxAge: 2 }, T0 + 5000),
    ).toBe(false);
  });

  it('keeps the smallest max_age asked for a challenge', async () => {
    const { freshness } = setup();
    await freshness.demand({ ...REQUEST, maxAge: 60 }, T0);
    await freshness.demand({ ...REQUEST, maxAge: 3600 }, T0);
    expect(await freshness.isFresh(REQUEST, T0 - 61_000)).toBe(false);
  });

  it.each([
    ['prompt=login', { prompt: 'login' }],
    ['prompt="consent login"', { prompt: 'consent login' }],
    ['max_age=0', { maxAge: 0 }],
  ])('%s: only a sign-in after the request arrived is fresh', async (_name, asked) => {
    const { freshness } = setup();
    expect(await freshness.demand({ ...REQUEST, ...asked }, T0 - 1)).toBe(false);
    expect(await freshness.demand({ ...REQUEST, ...asked }, T0)).toBe(false);

    jest.setSystemTime(T0 + 30_000);
    // The same request resumed after the sign-in: the first arrival still counts.
    expect(await freshness.demand({ ...REQUEST, ...asked }, T0 + 20_000)).toBe(true);
    // And the session from before it is still refused, with or without the parameter.
    expect(await freshness.demand({ ...REQUEST, ...asked }, T0 - 1)).toBe(false);
    expect(await freshness.isFresh(REQUEST, T0 - 1)).toBe(false);
    expect(await freshness.isFresh(REQUEST, T0 + 20_000)).toBe(true);
  });

  it('the read-only answer never records an arrival, so prompt=login cannot be met through it', async () => {
    const { freshness, redis } = setup();
    expect(await freshness.isFresh({ ...REQUEST, prompt: 'login' }, T0 + 5)).toBe(false);
    expect(await freshness.isFresh({ ...REQUEST, maxAge: 0 }, T0 + 5)).toBe(false);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('stores the demand under a digest, for a day', async () => {
    const { freshness, redis } = setup();
    await freshness.demand({ ...REQUEST, prompt: 'login' }, undefined);
    const [key, , ttl] = redis.set.mock.calls[0]!;
    expect(key).toMatch(/^oauth:auth-freshness:[0-9a-f]{64}$/);
    expect(key).not.toContain(REQUEST.codeChallenge);
    expect(ttl).toBe(FRESHNESS_DEMAND_TTL_SECONDS);
  });

  it('assertFresh refuses a stale session with 401 insufficient_user_authentication', async () => {
    const { freshness } = setup();
    await freshness.demand({ ...REQUEST, prompt: 'login' }, T0 - 1);
    await expect(freshness.assertFresh(REQUEST, T0 - 1)).rejects.toMatchObject({
      status: 401,
      response: { error: 'insufficient_user_authentication' },
    });
    await expect(freshness.assertFresh(REQUEST, T0 + 1)).resolves.toBeUndefined();
  });

  it('a store that cannot be read fails the request instead of passing it', async () => {
    const { freshness, redis } = setup();
    redis.get.mockRejectedValueOnce(new Error('redis down'));
    await expect(freshness.isFresh(REQUEST, T0)).rejects.toThrow('redis down');
  });

  it('an unreadable record counts as a sign-in asked for now', async () => {
    const { freshness, redis } = setup();
    await freshness.demand({ ...REQUEST, maxAge: 300 }, T0);
    const key = redis.set.mock.calls[0]![0];
    redis.store.set(key, '{not json');
    expect(await freshness.isFresh(REQUEST, T0 - 1)).toBe(false);
  });
});

describe('the max_age parameter', () => {
  it.each([
    ['0', 0],
    ['300', 300],
    [' 60 ', 60],
    [3600, 3600],
  ])('%p is %p seconds', (raw, seconds) => {
    expect(maxAgeSeconds(maxAgeParam(raw))).toBe(seconds);
  });

  it.each([undefined, null, ''])('%p is "not sent"', (raw) => {
    expect(maxAgeParam(raw)).toBeUndefined();
    expect(maxAgeSeconds(maxAgeParam(raw))).toBeUndefined();
  });

  it.each([
    '-1',
    '1.5',
    'abc',
    '1e3',
    '0x10',
    '12345678901',
    -5,
    1.5,
    ['60', '0'],
    { a: 1 },
    true,
    ' ',
  ])('%p is refused as invalid_request', (raw) => {
    expect(() => maxAgeSeconds(maxAgeParam(raw))).toThrow(
      expect.objectContaining({
        status: 400,
        response: expect.objectContaining({ error: 'invalid_request' }),
      }),
    );
  });
});

/**
 * OAuthService takes the service as an optional dependency (the unit suite
 * builds it by constructor), and a valve that is not wired refuses nothing:
 * the module must provide it, and Nest must hand it over.
 */
describe('the code valve is given the freshness check inside Nest', () => {
  it('OAuthModule provides it, and OAuthService receives it', async () => {
    const providers = Reflect.getMetadata('providers', OAuthModule) as unknown[];
    expect(providers).toContain(AuthFreshnessService);
    expect(providers).toContain(OAuthService);

    const moduleRef = await Test.createTestingModule({
      providers: [OAuthService, AuthFreshnessService],
    })
      .useMocker(() => ({}))
      .compile();
    const valve = moduleRef.get(OAuthService) as unknown as { freshness: unknown };
    expect(valve.freshness).toBe(moduleRef.get(AuthFreshnessService));
  });
});
