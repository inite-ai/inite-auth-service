import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { RedisService } from '../redis.service';

type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

/** How long Redis is left alone after it failed, before it is asked again. */
const RETRY_AFTER_FAILURE_MS = 5_000;
const KEY_PREFIX = 'throttle:';

/**
 * Where every `@Throttle` limit and every ThrottlerGuard subclass keeps its
 * counters: Redis, so a limit survives a restart and holds across instances.
 * In process memory (the library default) a deploy handed every caller a
 * fresh budget, and N instances gave each caller N budgets.
 *
 * The key is the guard's own (a SHA-256 over route, limit name and tracker:
 * the address, account or client the guard keys on), so no address or e-mail
 * is written to Redis in the clear.
 *
 * A window is counted from its first request and a caller over the limit is
 * blocked for the block duration, as before. Requests made while blocked are
 * counted too; they change nothing, the block has its own expiry.
 *
 * When Redis does not answer, the limit is counted in this process instead
 * (what it was before this storage existed) and Redis is asked again a few
 * seconds later: an outage weakens the limits to per-instance, it never
 * turns them off and never turns a request into a 500. The stricter rule for
 * creating accounts is in signup/subnet-rate-limiter.service.ts.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly local = new ThrottlerStorageService();
  private redisDownUntil = 0;

  constructor(private readonly redis: RedisService) {}

  // eslint-disable-next-line max-params -- the signature is @nestjs/throttler's ThrottlerStorage
  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    if (Date.now() >= this.redisDownUntil) {
      try {
        return await this.incrementInRedis(key, { ttl, limit, blockDuration });
      } catch (err) {
        this.redisDownUntil = Date.now() + RETRY_AFTER_FAILURE_MS;
        // Stable event name: to be moved onto the security-event catalogue.
        this.logger.warn(
          JSON.stringify({
            event: 'rate_limit.store_unavailable',
            fallback: 'process',
            error: err instanceof Error ? err.message : 'unknown',
          }),
        );
      }
    }
    return this.local.increment(key, ttl, limit, blockDuration, throttlerName);
  }

  private async incrementInRedis(
    key: string,
    opts: { ttl: number; limit: number; blockDuration: number },
  ): Promise<ThrottlerStorageRecord> {
    const hits = `${KEY_PREFIX}${key}:hits`;
    const block = `${KEY_PREFIX}${key}:block`;
    const state = await this.redis.throttleHit({ hits, block }, opts.ttl);
    let blockLeftMs = state.blockLeftMs;
    if (blockLeftMs <= 0 && state.hits > opts.limit) {
      // NX: of two requests crossing the limit together, one starts the block.
      await this.redis.setIfAbsentMs(block, '1', opts.blockDuration);
      blockLeftMs = opts.blockDuration;
    }
    const isBlocked = blockLeftMs > 0;
    return {
      totalHits: state.hits,
      timeToExpire: Math.ceil(Math.max(state.windowLeftMs, 0) / 1000),
      isBlocked,
      timeToBlockExpire: isBlocked ? Math.ceil(blockLeftMs / 1000) : 0,
    };
  }

  onApplicationShutdown(): void {
    this.local.onApplicationShutdown();
  }
}
