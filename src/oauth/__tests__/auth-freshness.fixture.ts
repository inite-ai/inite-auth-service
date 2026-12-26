import { AuthFreshnessService } from '../auth-freshness.service';

/** The real AuthFreshnessService over a store in memory, for suites that build a controller by hand. */
export function freshnessInMemory() {
  const store = new Map<string, string>();
  const redis = {
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    set: jest.fn(
      async (key: string, value: string, _ttlSeconds: number) => void store.set(key, value),
    ),
  };
  return { store, redis, freshness: new AuthFreshnessService(redis as never) };
}
