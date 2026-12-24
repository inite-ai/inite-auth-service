import type { User } from '@prisma/client';
import type { SettingsService } from '../common/settings/settings.service';
import {
  asOrdinaryUser,
  hasFreshPasskey,
  isOperatorAccount,
  operatorRequiresPasskey,
  operatorTokenTtlSeconds,
  passkeyAtFromClaims,
  passkeyClaims,
  type PasskeyAuthn,
} from '../auth/operator-assurance';
import { PLATFORM_ROLE_NAMES } from './issued-roles';

/** What the operator rule decided for one user grant (code, device, refresh). */
export interface OperatorGrant<U> {
  /** The account as the issuer may read it: an ordinary user when held back. */
  user: U;
  /** `amr` + `auth_time`, on a token that says "operator" under the rule. */
  proof: { amr?: string[]; auth_time?: number };
  /** The longest such a token may live, in seconds; undefined = the usual TTL. */
  ttlCap?: number;
}

/**
 * The single place a user grant learns whether it may say "operator" (issue
 * #363, auth/operator-assurance.ts). With OPERATOR_REQUIRES_PASSKEY off, or
 * for an account that is no operator, nothing changes. With it on:
 *
 *   - a passkey ceremony no older than OPERATOR_PASSKEY_MAX_AGE behind the
 *     grant: the token is an operator's, states `amr` and `auth_time` so a
 *     resource server can check them, and lives at most OPERATOR_TOKEN_TTL;
 *   - otherwise: the token is issued as for an ordinary user (no
 *     `platform_role`, no platform word in `roles`, no `admin` scope).
 *
 * Every user grant and every rotation passes generateTokens, so a refresh
 * re-reads the ceremony's age and the claim ends when it ages out.
 *
 * Before any of that, the client (docs/TOKEN-ACCEPTANCE.md, operator-client.ts): a token
 * says "operator" only when it is issued to a client marked to carry
 * operator power. For every other client (a self-registered one, an
 * assistant or CLI a person connected, a device-flow client) an operator's
 * grant is issued as an ordinary user's, whatever the passkey rule says.
 */
export function operatorGrant<U extends Pick<User, 'metadata'>>(
  settings: SettingsService,
  user: U,
  grant: { authn?: PasskeyAuthn; clientCarries: boolean },
): OperatorGrant<U> {
  const { authn } = grant;
  if (!isOperatorAccount(user)) return { user, proof: {} };
  if (!grant.clientCarries) return { user: asOrdinaryUser(user), proof: {} };
  if (!operatorRequiresPasskey(settings)) return { user, proof: {} };
  if (!hasFreshPasskey(settings, authn)) return { user: asOrdinaryUser(user), proof: {} };
  return {
    user,
    proof: passkeyClaims(authn ?? {}) ?? {},
    ttlCap: operatorTokenTtlSeconds(settings),
  };
}

/**
 * The same rule for RFC 8693 token exchange, read from the subject token's
 * own claims. A subject token that says `platform_role` keeps it across the
 * exchange only if it also states a fresh passkey ceremony; otherwise the
 * operator claim and the platform words in `roles` are dropped before
 * anything is derived from the subject (scopes, carried claims).
 */
export function operatorSubject(
  settings: SettingsService,
  subject: Record<string, unknown>,
): { subject: Record<string, unknown>; ttlCap?: number } {
  if (!operatorRequiresPasskey(settings) || subject.platform_role !== 'superadmin') {
    return { subject };
  }
  if (hasFreshPasskey(settings, { passkeyAt: passkeyAtFromClaims(subject) })) {
    return { subject, ttlCap: operatorTokenTtlSeconds(settings) };
  }
  const { platform_role: _dropped, ...rest } = subject;
  const roles = Array.isArray(rest.roles)
    ? rest.roles.filter(
        (r) => typeof r !== 'string' || !PLATFORM_ROLE_NAMES.includes(r.toLowerCase()),
      )
    : rest.roles;
  return { subject: { ...rest, roles } };
}
