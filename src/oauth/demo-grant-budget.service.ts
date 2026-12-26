import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ThrottlerException, type ThrottlerStorage } from '@nestjs/throttler';
import { RedisThrottlerStorage } from '../common/throttle/redis-throttler.storage';
import { DEMO_RATE_PER_CLIENT, DEMO_RATE_WINDOW_MS } from './demo-grant';

/**
 * The demo grant's budget per client (demo-grant.ts has the number and why).
 *
 * Counted for the client that authenticated, after it did, and never for the
 * `client_id` a request merely wrote: a bucket named by an unauthenticated
 * parameter is one anybody can empty for the client it names. Every demo
 * request of the client counts, refused ones too, so a client probing
 * personas runs out as fast as one minting tokens. What arrives before a
 * client is known is limited by address (demo-grant-throttler.guard.ts).
 */
@Injectable()
export class DemoGrantBudget {
  constructor(@Inject(RedisThrottlerStorage) private readonly storage: ThrottlerStorage) {}

  /** Count one demo request of this client; past the budget, 429 for the rest of the window. */
  async spend(clientId: string): Promise<void> {
    // Hashed like every key of this store, though a client id is no secret.
    const key = createHash('sha256').update(`oauth:demo:client:${clientId}`).digest('hex');
    const { isBlocked } = await this.storage.increment(
      key,
      DEMO_RATE_WINDOW_MS,
      DEMO_RATE_PER_CLIENT,
      DEMO_RATE_WINDOW_MS,
      'demo-grant-client',
    );
    if (isBlocked) throw new ThrottlerException();
  }
}
