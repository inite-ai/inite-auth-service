import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../redis.service';
import { SettingsService } from '../settings/settings.service';
import { settingDef } from '../settings/settings.registry';
import { durationSeconds } from '../duration';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { subnetOf } from '../ip-subnet';

/**
 * What is counted per network, the settings that bound it, and what happens
 * when Redis cannot count. Creating an account fails closed: an account made
 * while nothing is counted is made outside every quota, and it stays.
 * Signing in fails open: refusing every sign-in because a counter is away
 * locks out the people the limit is there to protect, and the per-address
 * and per-account limits keep counting in process memory meanwhile
 * (throttle/redis-throttler.storage.ts).
 */
const BUCKETS = {
  signup: {
    limit: 'SIGNUP_SUBNET_LIMIT',
    window: 'SIGNUP_SUBNET_WINDOW',
    message: 'Too many registrations from this network. Try again later.',
    whenUncounted: 'closed',
  },
  login: {
    limit: 'LOGIN_SUBNET_LIMIT',
    window: 'LOGIN_SUBNET_WINDOW',
    message: 'Too many sign-in attempts from this network. Try again later.',
    whenUncounted: 'open',
  },
} as const;

export type SubnetBucket = keyof typeof BUCKETS;

const GLOBAL_SIGNUP_WINDOW_SECONDS = 3600;

/** A ceiling for everyone together, in a fixed hour: its setting, its counter and what a refusal is logged as. */
interface Ceiling {
  limit: string;
  key: string;
  what: string;
  event: string;
}
const GLOBAL_CEILING: Ceiling = {
  limit: 'SIGNUP_GLOBAL_HOURLY_LIMIT',
  key: 'signup:global',
  what: 'signup limit',
  event: 'auth.flood.signup_ceiling',
};
const NO_EMAIL_CEILING: Ceiling = {
  limit: 'SIGNUP_NO_EMAIL_HOURLY_LIMIT',
  key: 'signup:no-email',
  what: 'signup limit (no e-mail)',
  event: 'auth.flood.signup_ceiling.no_email',
};

/**
 * Limits per network (IPv4 /24, IPv6 /64), next to the per-address ones.
 *
 * The per-address throttles are passed by moving to the next address of the
 * same allocation, without any single address standing out. The limits are
 * runtime settings (Admin → Settings) with code defaults, read on every
 * call; 0 turns one off.
 */
@Injectable()
export class SubnetRateLimiter {
  private readonly logger = new Logger(SubnetRateLimiter.name);

  constructor(
    private readonly settings: SettingsService,
    private readonly redis: RedisService,
    private readonly audit: OAuthAuditService,
  ) {}

  /** The effective limit and window; a value that is not a number falls back to the default. */
  bounds(bucket: SubnetBucket): { limit: number; windowSeconds: number } {
    const def = BUCKETS[bucket];
    return {
      limit: this.wholeNumber(def.limit),
      windowSeconds:
        durationSeconds(this.settings.value(def.window)) ??
        durationSeconds(settingDef(def.window)?.default ?? '') ??
        3600,
    };
  }

  /**
   * Count one event for the address's network; 429 once the network is over
   * its limit. An address that cannot be read (`unknown`) is not counted:
   * one shared bucket for every such caller would let one of them lock out
   * the rest.
   */
  async consume(bucket: SubnetBucket, ip: string | undefined | null): Promise<void> {
    const subnet = subnetOf(ip);
    const { limit, windowSeconds } = this.bounds(bucket);
    if (!subnet || limit === 0 || windowSeconds <= 0) return;

    const count = await this.count(`subnet:${bucket}:${subnet}`, windowSeconds, BUCKETS[bucket].whenUncounted);
    if (count === null || count <= limit) return;

    this.logger.warn(`${bucket} limit: ${subnet} is at ${count} in ${windowSeconds}s (limit ${limit})`);
    // Best effort: an observability failure must not turn a 429 into a 500.
    this.audit
      .record({
        event: `auth.flood.subnet_blocked.${bucket}`,
        ip: ip ?? null,
        success: false,
        errorMessage: `${subnet} made ${count} ${bucket} attempts in ${windowSeconds}s`,
        metadata: { subnet, count, limit, windowSeconds },
      })
      .catch((e: unknown) =>
        this.logger.warn(`audit write failed: ${e instanceof Error ? e.message : 'unknown'}`),
      );
    throw new HttpException(
      {
        message: BUCKETS[bucket].message,
        error: 'subnet_rate_limited',
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Count one account about to be created against the ceiling for everyone
   * together (SIGNUP_GLOBAL_HOURLY_LIMIT, a fixed hour); 429 once it is
   * reached. The per-network limit is passed by spreading over networks;
   * this one does not ask where the caller is.
   */
  async consumeGlobalSignup(door: string): Promise<void> {
    await this.consumeCeiling(GLOBAL_CEILING, door);
  }

  /**
   * The same for an account about to be created without an e-mail address
   * (SIGNUP_NO_EMAIL_HOURLY_LIMIT): a narrower ceiling of its own, counted
   * for everyone together, on top of the two above.
   */
  async consumeNoEmailSignup(door: string): Promise<void> {
    await this.consumeCeiling(NO_EMAIL_CEILING, door);
  }

  private async consumeCeiling(ceiling: Ceiling, door: string): Promise<void> {
    const limit = this.wholeNumber(ceiling.limit);
    if (limit === 0) return;
    const count = await this.count(ceiling.key, GLOBAL_SIGNUP_WINDOW_SECONDS, 'closed');
    if (count === null || count <= limit) return;

    this.logger.warn(
      `${ceiling.what}: ${count} accounts asked for in ${GLOBAL_SIGNUP_WINDOW_SECONDS}s (limit ${limit}), door ${door}`,
    );
    // Best effort: an observability failure must not turn a 429 into a 500.
    this.audit
      .record({
        event: ceiling.event,
        success: false,
        errorMessage: `${count} accounts asked for in ${GLOBAL_SIGNUP_WINDOW_SECONDS}s`,
        metadata: { door, count, limit, windowSeconds: GLOBAL_SIGNUP_WINDOW_SECONDS },
      })
      .catch((e: unknown) =>
        this.logger.warn(`audit write failed: ${e instanceof Error ? e.message : 'unknown'}`),
      );
    throw new HttpException(
      {
        message: 'Registration is busy right now. Try again later.',
        error: 'signup_rate_limited',
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * One event in a fixed window in Redis, shared by every instance. When
   * Redis does not answer: `closed` refuses the request (503), `open` lets
   * it through uncounted (null).
   */
  private async count(key: string, windowSeconds: number, whenUncounted: 'open' | 'closed'): Promise<number | null> {
    try {
      return await this.redis.incrWithTtl(key, windowSeconds);
    } catch (err) {
      // Stable event name: to be moved onto the security-event catalogue.
      this.logger.warn(
        JSON.stringify({
          event: 'rate_limit.store_unavailable',
          fallback: whenUncounted,
          step: key.startsWith('subnet:login') ? 'login_network' : 'signup',
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      if (whenUncounted === 'open') return null;
      throw new HttpException(
        {
          message: 'Registration is not available right now. Try again later.',
          error: 'signup_unavailable',
          statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  private wholeNumber(key: string): number {
    const fallback = Number(settingDef(key)?.default ?? 0);
    const raw = this.settings.value(key).trim();
    return /^\d+$/.test(raw) ? Number(raw) : fallback;
  }
}
