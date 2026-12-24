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
