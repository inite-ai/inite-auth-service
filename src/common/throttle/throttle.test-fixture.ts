import type { RedisService } from '../redis.service';

/**
 * The Redis calls the rate limits make, in memory, with a clock the test
 * moves. `down()` makes every call fail, as a Redis that does not answer.
 * Several services built over one instance share its state, as several app
 * instances share one Redis.
 */
export function fakeThrottleRedis(startMs = 1_700_000_000_000) {
  let now = startMs;
  let failing = false;
  const values = new Map<string, { value: string; expiresAt: number }>();
  const sorted = new Map<string, Map<string, number>>();
  let calls = 0;

  const live = (key: string) => {
    const entry = values.get(key);
    if (entry && entry.expiresAt <= now) values.delete(key);
    return values.get(key);
  };
  const pttl = (key: string): number => {
    const entry = live(key);
    return entry ? entry.expiresAt - now : -2;
  };
  const step = (): void => {
    calls += 1;
    if (failing) throw new Error('connect ECONNREFUSED');
  };
  const setNx = (key: string, value: string, ttlMs: number): boolean => {
    if (live(key)) return false;
    values.set(key, { value, expiresAt: now + ttlMs });
    return true;
  };
  const incr = (key: string, ttlMs: number): number => {
    setNx(key, '0', ttlMs);
    const entry = values.get(key)!;
    entry.value = String(Number(entry.value) + 1);
    return Number(entry.value);
  };
  const window = (key: string, at: { nowMs: number; windowMs: number }): Map<string, number> => {
    const set = sorted.get(key) ?? new Map<string, number>();
    for (const [member, seen] of set) if (seen <= at.nowMs - at.windowMs) set.delete(member);
    sorted.set(key, set);
    return set;
  };

  const api = {
    async throttleHit(keys: { hits: string; block: string }, windowMs: number) {
      step();
      return {
        hits: incr(keys.hits, windowMs),
        windowLeftMs: pttl(keys.hits),
        blockLeftMs: pttl(keys.block),
      };
    },
    async setIfAbsentMs(key: string, value: string, ttlMs: number) {
      step();
      return setNx(key, value, ttlMs);
    },
    async setIfAbsent(key: string, value: string, ttlSeconds: number) {
      step();
      return setNx(key, value, ttlSeconds * 1000);
    },
    async set(key: string, value: string, ttlSeconds: number) {
      step();
      values.set(key, { value, expiresAt: now + ttlSeconds * 1000 });
    },
    async del(key: string) {
      step();
      values.delete(key);
    },
    async exists(key: string) {
      step();
      return !!live(key);
    },
    async incrWithTtl(key: string, ttlSeconds: number) {
      step();
      return incr(key, ttlSeconds * 1000);
    },
    async sAddWithTtl() {
      step();
      return 1;
    },
    async slidingAdd(key: string, member: string, at: { nowMs: number; windowMs: number }) {
      step();
      const set = window(key, at);
      set.delete(member);
      set.set(member, at.nowMs);
      return set.size;
    },
    async slidingCount(key: string, at: { nowMs: number; windowMs: number }) {
      step();
      return window(key, at).size;
    },
    async slidingSeenAt(key: string, rank: number) {
      step();
      const seen = [...(sorted.get(key)?.values() ?? [])].sort((a, b) => a - b);
      return seen[rank] ?? null;
    },
  };

  return {
    redis: api as unknown as RedisService,
    /** Move the clock; Date.now() follows when the test uses jest's fake timers. */
    advance(ms: number): void {
      now += ms;
    },
    now: () => now,
    down(): void {
      failing = true;
    },
    up(): void {
      failing = false;
    },
    calls: () => calls,
    keys: () => [...values.keys(), ...sorted.keys()],
  };
}
