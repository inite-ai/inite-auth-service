import { createHash } from 'node:crypto';
import { RedisThrottlerStorage } from '../redis-throttler.storage';
import { fakeThrottleRedis } from '../throttle.test-fixture';
import { defaultThrottleTracker } from '../../network-throttler.guard';

/**
 * The `@Throttle` limits count in Redis, not in the process: a restart does
 * not hand every caller a fresh budget, and several instances share one
 * count. When Redis is away the limit is kept per process instead.
 */
const LIMIT = 5;
const WINDOW_MS = 60_000;
const hit = (storage: RedisThrottlerStorage, key = 'k') =>
  storage.increment(key, WINDOW_MS, LIMIT, WINDOW_MS, 'default');

describe('rate-limit counters live in Redis', () => {
  beforeEach(() => jest.useFakeTimers({ now: 1_700_000_000_000 }));
  afterEach(() => jest.useRealTimers());

  it('counts a caller across a restart: a new instance continues the old count', async () => {
    const store = fakeThrottleRedis();
    const before = new RedisThrottlerStorage(store.redis);
    for (let i = 0; i < LIMIT; i++) await hit(before);
    before.onApplicationShutdown();

    const after = new RedisThrottlerStorage(store.redis);
    const record = await hit(after);
    expect(record.totalHits).toBe(LIMIT + 1);
    expect(record.isBlocked).toBe(true);
    after.onApplicationShutdown();
  });

  it('counts a caller across instances: two of them share one budget', async () => {
    const store = fakeThrottleRedis();
    const a = new RedisThrottlerStorage(store.redis);
    const b = new RedisThrottlerStorage(store.redis);
    const seen: number[] = [];
    for (let i = 0; i < 6; i++) seen.push((await hit(i % 2 ? a : b)).totalHits);
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
    expect((await hit(a)).isBlocked).toBe(true);
    a.onApplicationShutdown();
    b.onApplicationShutdown();
  });

  it('lets the limit through and blocks the request after it, saying for how long', async () => {
    const store = fakeThrottleRedis();
    const storage = new RedisThrottlerStorage(store.redis);
    for (let i = 1; i <= LIMIT; i++) {
      expect(await hit(storage)).toMatchObject({
        totalHits: i,
        isBlocked: false,
        timeToBlockExpire: 0,
        timeToExpire: 60,
      });
    }
    expect(await hit(storage)).toMatchObject({ isBlocked: true, timeToBlockExpire: 60 });
    store.advance(20_000);
    expect(await hit(storage)).toMatchObject({ isBlocked: true, timeToBlockExpire: 40 });
    storage.onApplicationShutdown();
  });

  it('gives the budget back when the window and the block have run out', async () => {
    const store = fakeThrottleRedis();
    const storage = new RedisThrottlerStorage(store.redis);
    for (let i = 0; i <= LIMIT; i++) await hit(storage);
    store.advance(WINDOW_MS + 1);
    expect(await hit(storage)).toMatchObject({ totalHits: 1, isBlocked: false });
    storage.onApplicationShutdown();
  });

  it('keeps one caller’s count apart from another’s', async () => {
    const store = fakeThrottleRedis();
    const storage = new RedisThrottlerStorage(store.redis);
    for (let i = 0; i <= LIMIT; i++) await hit(storage, 'one');
    expect(await hit(storage, 'two')).toMatchObject({ totalHits: 1, isBlocked: false });
    storage.onApplicationShutdown();
  });

  it('writes no address to Redis in the clear: the key is the guard’s hash of it', async () => {
    const store = fakeThrottleRedis();
    const storage = new RedisThrottlerStorage(store.redis);
    const address = defaultThrottleTracker({ ip: '203.0.113.7' });
    // What ThrottlerGuard.generateKey hands the storage.
    await hit(
      storage,
      createHash('sha256').update(`AuthController-login-default-${address}`).digest('hex'),
    );
    expect(store.keys().join(' ')).not.toContain('203.0.113');
    storage.onApplicationShutdown();
  });
});

describe('rate limits when Redis does not answer', () => {
  beforeEach(() => jest.useFakeTimers({ now: 1_700_000_000_000 }));
  afterEach(() => jest.useRealTimers());

  it('still limits, counting in the process, and never fails the request', async () => {
    const store = fakeThrottleRedis();
    store.down();
    const storage = new RedisThrottlerStorage(store.redis);
    for (let i = 1; i <= LIMIT; i++)
      expect(await hit(storage)).toMatchObject({ totalHits: i, isBlocked: false });
    expect((await hit(storage)).isBlocked).toBe(true);
    storage.onApplicationShutdown();
  });

  it('leaves Redis alone for a few seconds after a failure, then asks again', async () => {
    const store = fakeThrottleRedis();
    const storage = new RedisThrottlerStorage(store.redis);
    store.down();
    await hit(storage);
    const asked = store.calls();
    await hit(storage);
    await hit(storage);
    expect(store.calls()).toBe(asked);

    store.up();
    jest.advanceTimersByTime(5_001);
    await hit(storage);
    expect(store.calls()).toBeGreaterThan(asked);
    storage.onApplicationShutdown();
  });
});
