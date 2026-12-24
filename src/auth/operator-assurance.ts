import type { User } from '@prisma/client';
import { resolveAdminScope } from '../admin/admin-scope';
import type { SettingsService } from '../common/settings/settings.service';
import { durationSeconds } from '../oauth/token-expiry';

/**
 * Operator power needs a recent passkey (issue #363).
 *
 * A platform operator (`users.metadata` says superadmin, admin-scope.ts) used
 * to be one in every token and at the admin API however the session was
 * built: a password, an e-mail code and a link all ended in
 * `platform_role: "superadmin"`. With OPERATOR_REQUIRES_PASSKEY on, the
 * account is an operator only while its grant carries a passkey (WebAuthn)
 * ceremony no older than OPERATOR_PASSKEY_MAX_AGE; otherwise it is an ordinary
 * user everywhere, and nothing else about its tokens changes.
 *
 * The time of the ceremony travels with the grant: session → authorization
 * code / device authorization → refresh token (`passkeyAuthAt`), so a refresh
 * re-reads it and the claim ends when the ceremony ages out.
 */
export const OPERATOR_REQUIRES_PASSKEY = 'OPERATOR_REQUIRES_PASSKEY';
export const OPERATOR_PASSKEY_MAX_AGE = 'OPERATOR_PASSKEY_MAX_AGE';
export const OPERATOR_TOKEN_TTL = 'OPERATOR_TOKEN_TTL';

/** RFC 8176 value this server writes for a passkey ceremony (passkey.controller.ts). */
export const PASSKEY_AMR = 'fido';

/** The error an operator without a fresh passkey gets where a prompt can follow. */
export const PASSKEY_STEP_UP_REQUIRED = 'passkey_step_up_required';

/** How a grant was authenticated, as far as the operator rule reads it. */
export interface PasskeyAuthn {
  amr?: readonly string[] | null;
  /** When the last passkey ceremony behind this grant completed. */
  passkeyAt?: Date | null;
}

/** Clock skew allowed for a ceremony time that is slightly ahead of this host. */
const SKEW_MS = 60 * 1000;

export function operatorRequiresPasskey(settings: SettingsService | undefined): boolean {
  return settings?.flag(OPERATOR_REQUIRES_PASSKEY) === true;
}

export function passkeyMaxAgeSeconds(settings: SettingsService): number {
  return durationSeconds(settings.value(OPERATOR_PASSKEY_MAX_AGE, '12h')) ?? 12 * 3600;
}

/** The longest a token that says "operator" may live, in seconds. */
export function operatorTokenTtlSeconds(settings: SettingsService): number {
  return durationSeconds(settings.value(OPERATOR_TOKEN_TTL, '10m')) ?? 600;
}

/** A passkey ceremony no older than OPERATOR_PASSKEY_MAX_AGE stands behind this grant. */
export function hasFreshPasskey(
  settings: SettingsService,
  authn: PasskeyAuthn | null | undefined,
  now: Date = new Date(),
): boolean {
  const at = authn?.passkeyAt;
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) return false;
  const ageMs = now.getTime() - at.getTime();
  return ageMs >= -SKEW_MS && ageMs <= passkeyMaxAgeSeconds(settings) * 1000;
}

/** The account is a platform operator by its own row (never by a membership). */
export function isOperatorAccount(user: { metadata?: unknown }): boolean {
  const metadata = (user.metadata as Record<string, unknown> | null | undefined) ?? {};
  return resolveAdminScope({ metadata })?.kind === 'superadmin';
}

/** An operator account that the rule currently holds back. */
export function operatorNeedsPasskey(
  settings: SettingsService | undefined,
  user: { metadata?: unknown },
  authn: PasskeyAuthn | null | undefined,
): boolean {
  if (!settings || !operatorRequiresPasskey(settings)) return false;
  return isOperatorAccount(user) && !hasFreshPasskey(settings, authn);
}

/**
 * The same account with the operator signal taken out of its metadata, for
 * the token issuer: every rule downstream (platform_role, the platform words
 * in `roles`, the `admin` scope) then answers as for an ordinary user.
 */
export function asOrdinaryUser<T extends Pick<User, 'metadata'>>(user: T): T {
  const metadata = { ...((user.metadata as Record<string, unknown> | null) ?? {}) };
  delete metadata.isSuperadmin;
  if (Array.isArray(metadata.roles)) {
    metadata.roles = metadata.roles.filter((r) => r !== 'superadmin');
  }
  return { ...user, metadata: metadata as T['metadata'] };
}

/** The passkey ceremony a signed token of ours states (`amr` + `auth_time`). */
export function passkeyAtFromClaims(claims: { amr?: unknown; auth_time?: unknown }): Date | null {
  const amr = Array.isArray(claims.amr) ? claims.amr : [];
  if (!amr.includes(PASSKEY_AMR) || typeof claims.auth_time !== 'number') return null;
  return new Date(claims.auth_time * 1000);
}

/** `amr` and `auth_time` as a token carries them, for a grant with a passkey ceremony. */
export function passkeyClaims(authn: PasskeyAuthn): { amr: string[]; auth_time: number } | null {
  if (!authn.passkeyAt) return null;
  const amr = [...new Set([...(authn.amr ?? []), PASSKEY_AMR])];
  return { amr, auth_time: Math.floor(authn.passkeyAt.getTime() / 1000) };
}
