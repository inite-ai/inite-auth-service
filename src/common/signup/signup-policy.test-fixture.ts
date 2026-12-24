import { fakeSettings } from '../settings/settings.test-fixture';
import { SignupPolicyService } from './signup-policy.service';
import { SubnetRateLimiter } from './subnet-rate-limiter.service';
import type { RedisService } from '../redis.service';
import type { OAuthAuditService } from '../../audit/oauth-audit.service';

/** The one Redis call the subnet limiter makes, over a Map. Windows never expire here. */
export function fakeCounterRedis() {
  const counts = new Map<string, number>();
  const ttls = new Map<string, number>();
  return {
    counts,
    ttls,
    incrWithTtl: async (key: string, ttlSeconds: number): Promise<number> => {
      if (!counts.has(key)) ttls.set(key, ttlSeconds);
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return next;
    },
  };
}

/** A real SubnetRateLimiter over {@link fakeCounterRedis} and a settings map. */
export function fakeSubnetLimiter(env: Record<string, string | undefined> = {}) {
  const redis = fakeCounterRedis();
  /** Every audit event the limiter wrote. */
  const events: Array<{ event: string; success: boolean }> = [];
  const audit = {
    record: async (e: { event: string; success: boolean }): Promise<void> => void events.push(e),
  };
  const limiter = new SubnetRateLimiter(
    fakeSettings(env),
    redis as unknown as RedisService,
    audit as unknown as OAuthAuditService,
  );
  return { limiter, redis, events };
}

/**
 * A real SignupPolicyService for unit tests that construct a sign-up service
 * directly: the bundled disposable-mail list and the default limits, unless
 * `env` says otherwise.
 */
export function fakeSignupPolicy(env: Record<string, string | undefined> = {}): SignupPolicyService {
  return new SignupPolicyService(fakeSettings(env), fakeSubnetLimiter(env).limiter);
}
