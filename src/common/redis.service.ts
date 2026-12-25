import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client!: Redis;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit(): Promise<void> {
    const host = this.configService.get<string>('REDIS_HOST', 'localhost');
    const port = this.configService.get<number>('REDIS_PORT', 6379);
    const password = this.configService.get<string>('REDIS_PASSWORD');

    this.client = new Redis({
      host,
      port,
      password: password && password.trim().length > 0 ? password : undefined,
      lazyConnect: false,
      maxRetriesPerRequest: 3,
    });

    this.client.on('error', (err) =>
      this.logger.error(`Redis error: ${err.message}`),
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.quit();
  }

  /** Set key with TTL in seconds. */
  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.client.set(key, value, 'EX', ttlSeconds);
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  /**
   * Atomically read and delete a key. Returns null if missing/expired.
   * Used for one-shot tokens (WebAuthn challenges, SIWE nonces, etc.)
   * to prevent replay.
   */
  async getDel(key: string): Promise<string | null> {
    return this.client.getdel(key);
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
  }

  async ping(): Promise<string> {
    return this.client.ping();
  }

  /**
   * Add a member to a set and return the resulting cardinality.
   * Single round-trip; sets a TTL so the bucket auto-prunes.
   * Used by anti-flood/anomaly counters that need "distinct values
   * seen from this key in the last N seconds".
   */
  async sAddWithTtl(
    key: string,
    member: string,
    ttlSeconds: number,
  ): Promise<number> {
    const pipeline = this.client.pipeline();
    pipeline.sadd(key, member);
    pipeline.scard(key);
    pipeline.expire(key, ttlSeconds);
    const results = await pipeline.exec();
    const card = results?.[1]?.[1];
    return typeof card === 'number' ? card : 0;
  }

  /**
   * Count one event in a fixed window and return the count so far. The
   * window starts at the first event (`SET NX EX`) and INCR leaves the TTL
   * alone, so a caller that keeps knocking does not push its own expiry out.
   * One round-trip.
   */
  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    const results = await this.client
      .multi()
      .set(key, '0', 'EX', ttlSeconds, 'NX')
      .incr(key)
      .exec();
    const count = results?.[1]?.[1];
    return typeof count === 'number' ? count : 0;
  }

  /** Adds one to a field of a hash that expires `ttlSeconds` after its last write. */
  async hashIncrWithTtl(key: string, field: string, ttlSeconds: number): Promise<void> {
    await this.client.multi().hincrby(key, field, 1).expire(key, ttlSeconds).exec();
  }

  /** How many fields a hash has; 0 when there is none. */
  async hashSize(key: string): Promise<number> {
    return this.client.hlen(key);
  }

  /** A hash of counters; empty when there is none. */
  async hashCounters(key: string): Promise<Record<string, number>> {
    const raw = await this.client.hgetall(key);
    return Object.fromEntries(Object.entries(raw).map(([field, n]) => [field, Number(n) || 0]));
  }

  /**
   * One hit of a rate limit whose window and block live in Redis
   * (throttle/redis-throttler.storage.ts): the hit count so far, what is left
   * of the window, and what is left of a block (-2 when there is none). The
   * window starts at the first hit and INCR leaves its expiry alone. One
   * round-trip, atomic (MULTI).
   */
  async throttleHit(
    keys: { hits: string; block: string },
    windowMs: number,
  ): Promise<{ hits: number; windowLeftMs: number; blockLeftMs: number }> {
    const results = await this.client
      .multi()
      .set(keys.hits, '0', 'PX', windowMs, 'NX')
      .incr(keys.hits)
      .pttl(keys.hits)
      .pttl(keys.block)
      .exec();
    const num = (i: number): number => {
      const [err, value] = results?.[i] ?? [];
      if (err || typeof value !== 'number') throw err ?? new Error('redis: unexpected reply');
      return value;
    };
    return { hits: num(1), windowLeftMs: num(2), blockLeftMs: num(3) };
  }

  /** Conditional set with a TTL in milliseconds; true when this call set it. */
  async setIfAbsentMs(key: string, value: string, ttlMs: number): Promise<boolean> {
    return (await this.client.set(key, value, 'PX', ttlMs, 'NX')) === 'OK';
  }

  /** Does the key exist? */
  async exists(key: string): Promise<boolean> {
    return (await this.client.exists(key)) === 1;
  }

  /**
   * A sliding window of distinct members: record `member` as seen at `nowMs`
   * (a member seen again moves forward, it is not counted twice), forget the
   * ones last seen before the window, and keep the key no longer than one
   * window past its last write. Returns how many distinct members it holds.
   */
  async slidingAdd(key: string, member: string, at: { nowMs: number; windowMs: number }): Promise<number> {
    const results = await this.client
      .multi()
      .zadd(key, at.nowMs, member)
      .zremrangebyscore(key, 0, at.nowMs - at.windowMs)
      .zcard(key)
      .pexpire(key, at.windowMs)
      .exec();
    const [err, count] = results?.[2] ?? [];
    if (err || typeof count !== 'number') throw err ?? new Error('redis: unexpected reply');
    return count;
  }

  /** Take one member back out of a sliding window (a count that turned out to be over its limit). */
  async slidingRemove(key: string, member: string): Promise<void> {
    await this.client.zrem(key, member);
  }

  /** How many distinct members the sliding window holds now. */
  async slidingCount(key: string, at: { nowMs: number; windowMs: number }): Promise<number> {
    const results = await this.client
      .multi()
      .zremrangebyscore(key, 0, at.nowMs - at.windowMs)
      .zcard(key)
      .exec();
    const [err, count] = results?.[1] ?? [];
    if (err || typeof count !== 'number') throw err ?? new Error('redis: unexpected reply');
    return count;
  }

  /** When the member at `rank` (0 = least recently seen) was last seen, in ms. */
  async slidingSeenAt(key: string, rank: number): Promise<number | null> {
    const [, score] = await this.client.zrange(key, rank, String(rank), 'WITHSCORES');
    return score === undefined ? null : Number(score);
  }

  /**
   * Conditional set with TTL. Returns true if the key was set (didn't
   * exist), false if it already existed. Used for "do this thing at
   * most once per N seconds" debouncing — e.g. admin notifications
   * triggered by a tripped guard.
   */
  async setIfAbsent(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    const result = await this.client.set(
      key,
      value,
      'EX',
      ttlSeconds,
      'NX',
    );
    return result === 'OK';
  }
}
