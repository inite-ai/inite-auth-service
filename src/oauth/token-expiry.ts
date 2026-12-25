import { durationSeconds } from '../common/duration';

// Kept at this path for src/auth/recent-auth.guard.ts and
// src/security-events/security-events.retention.ts; new code imports it from
// common/duration.
export { durationSeconds };

/**
 * A token TTL setting ('10m', '1h', '3600', '3600s') in seconds. The same
 * number is passed to `jwtService.sign` (a number there is seconds, where
 * jsonwebtoken reads a unitless STRING as milliseconds) and returned as
 * `expires_in` (RFC 6749 §5.1), so the token's `exp` and what the client is
 * told always agree.
 */
export function expirySeconds(expiry: string, fallbackSeconds: number): number {
  return durationSeconds(expiry) ?? fallbackSeconds;
}
