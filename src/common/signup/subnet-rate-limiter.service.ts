import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../redis.service';
import { SettingsService } from '../settings/settings.service';
import { settingDef } from '../settings/settings.registry';
import { durationSeconds } from '../../oauth/token-expiry';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { subnetOf } from '../ip-subnet';

/** What is counted per network, and the settings that bound it. */
const BUCKETS = {
  signup: {
    limit: 'SIGNUP_SUBNET_LIMIT',
    window: 'SIGNUP_SUBNET_WINDOW',
    message: 'Too many registrations from this network. Try again later.',
  },
  login: {
    limit: 'LOGIN_SUBNET_LIMIT',
    window: 'LOGIN_SUBNET_WINDOW',
    message: 'Too many sign-in attempts from this network. Try again later.',
  },
} as const;

export type SubnetBucket = keyof typeof BUCKETS;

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

    const count = await this.redis.incrWithTtl(`subnet:${bucket}:${subnet}`, windowSeconds);
    if (count <= limit) return;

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

  private wholeNumber(key: string): number {
    const fallback = Number(settingDef(key)?.default ?? 0);
    const raw = this.settings.value(key).trim();
    return /^\d+$/.test(raw) ? Number(raw) : fallback;
  }
}
