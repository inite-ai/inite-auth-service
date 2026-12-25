/**
 * Boot-time environment validation for ConfigModule (`validate` hook).
 *
 * Fail fast at startup instead of at the first token mint / DB query / crypto
 * op. Dependency-free (no Joi/zod) so it can't add a supply-chain surface to an
 * auth server. Production requires the full security-critical set; dev only
 * needs a database and a session/JWT secret so `docker compose up` still boots.
 */

import { SETTINGS_REGISTRY, validateSettingValue } from './settings/settings.registry';
import { writeLog } from './log-writer';

/** A boot-time warning, in the same line shape as every other log record. */
const warn = (msg: string): void => writeLog({ level: 'warn', context: 'Env', msg });

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

// key → reason, FATAL when missing in production. Only secrets on the core
// token path belong here — every login/refresh needs them, so booting without
// one is never correct. FIELD_ENCRYPTION_KEY rejoined this set once it was
// provisioned in the prod env (#108): now that at-rest 2FA/federation secrets
// depend on it, silently booting without it would let those writes fail at
// runtime instead of at deploy — so we fail fast again.
const PROD_REQUIRED: ReadonlyArray<readonly [string, string]> = [
  ['JWT_PRIVATE_KEY', 'RS256 token signing; the HS256 fallback is dev-only'],
  ['REFRESH_TOKEN_HMAC_SECRET', 'refresh-token hashing'],
  ['FIELD_ENCRYPTION_KEY', 'at-rest encryption of 2FA + federation secrets'],
];

// key → reason, WARN (not fatal) when missing in production. FieldCrypto is
// intentionally lazy: a missing key yields a disabled instance that only throws
// if an at-rest secret is actually written. Keep this list as the home for any
// future feature-gated secret that must not block boot when its feature is off.
const PROD_RECOMMENDED: ReadonlyArray<readonly [string, string]> = [];

// key → predicate → message, checked only when the value is present.
const FORMAT_RULES: ReadonlyArray<
  readonly [string, (v: string) => boolean, string]
> = [
  ['DATABASE_URL', (v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgres:// URL'],
  ['PORT', (v) => !Number.isNaN(Number(v)), 'must be numeric'],
  ['REDIS_PORT', (v) => !Number.isNaN(Number(v)), 'must be numeric'],
  // RFC 8705 — the trusted proxy header carrying the forwarded client cert.
  ['MTLS_CLIENT_CERT_HEADER', (v) => /^x-/i.test(v), 'must be an x- header name'],
];

/** Production-only checks: fatal required secrets + non-fatal recommendations. */
function checkProduction(
  config: Record<string, unknown>,
  errors: string[],
): void {
  for (const [key, why] of PROD_REQUIRED) {
    if (!present(config[key])) {
      errors.push(`${key} is required in production (${why})`);
    }
  }
  for (const [key, why] of PROD_RECOMMENDED) {
    if (!present(config[key])) {
      // Non-fatal: warn but let the app boot. The dependent feature fails
      // safe at point-of-use if it's ever exercised without the key.
      warn(`${key} is not set in production (${why})`);
    }
  }
}

/**
 * Operator settings given in env (SETTINGS_REGISTRY) are held to the same
 * validator as a value written from Admin → Settings. Before, a malformed
 * duration was read silently as something else: `REFRESH_REUSE_GRACE=off`
 * ran a 30 s grace, `JWT_ACCESS_TOKEN_EXPIRY=1hr` issued 10-minute tokens.
 * A bad duration fails boot in production; anything else (and anything in
 * dev) warns and falls back to the registry default, which the validated
 * config returned here then carries (ConfigService reads it first).
 */
function checkSettings(config: Record<string, unknown>, errors: string[]): void {
  const production = config.NODE_ENV === 'production';
  for (const def of SETTINGS_REGISTRY) {
    const value = config[def.key];
    if (!present(value)) continue;
    const problem = validateSettingValue(def, value);
    if (!problem) continue;
    if (production && def.type === 'duration') {
      errors.push(`${def.key} ${problem}`);
      continue;
    }
    const fallback = def.default ?? (def.type === 'flag' ? 'false' : undefined);
    warn(`${def.key} ${problem}; using ${fallback ?? 'the code default'}`);
    if (fallback !== undefined) config[def.key] = fallback;
  }
}

export function validateEnv(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const errors: string[] = [];

  if (!present(config.DATABASE_URL)) errors.push('DATABASE_URL is required');
  if (!present(config.SESSION_SECRET) && !present(config.JWT_SECRET)) {
    errors.push('SESSION_SECRET or JWT_SECRET is required');
  }

  if (config.NODE_ENV === 'production') checkProduction(config, errors);

  // RFC 8705 mTLS is opt-in. When enabled in production without a trusted CA,
  // the PKI (tls_client_auth) mode can't validate chains — warn but don't block
  // boot, since the self-signed variant works without a CA (fail-safe, like the
  // FieldCrypto lazy-key pattern above).
  if (
    config.NODE_ENV === 'production' &&
    config.MTLS_ENABLED === 'true' &&
    !present(config.MTLS_TRUSTED_CA_CERT)
  ) {
    warn(
      'MTLS_ENABLED is true but MTLS_TRUSTED_CA_CERT is not set — ' +
        'tls_client_auth (PKI) clients cannot be validated; ' +
        'self_signed_tls_client_auth still works',
    );
  }

  checkSettings(config, errors);

  for (const [key, ok, message] of FORMAT_RULES) {
    const value = config[key];
    if (present(value) && !ok(value)) errors.push(`${key} ${message}`);
  }

  if (errors.length > 0) {
    throw new Error(
      `Invalid environment configuration:\n  - ${errors.join('\n  - ')}`,
    );
  }
  return config;
}
