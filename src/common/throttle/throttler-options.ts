import type { ThrottlerAsyncOptions } from '@nestjs/throttler';
import { RedisThrottlerStorage } from './redis-throttler.storage';

/**
 * The global rate limit (60 requests a minute per caller) and where every
 * limit keeps its count: Redis (redis-throttler.storage.ts). One definition,
 * used by AppModule and by the test that restarts an app over the same Redis.
 */
export const THROTTLER_OPTIONS: ThrottlerAsyncOptions = {
  inject: [RedisThrottlerStorage],
  useFactory: (storage: RedisThrottlerStorage) => ({
    throttlers: [{ ttl: 60000, limit: 60 }],
    storage,
  }),
};
