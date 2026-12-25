import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { emitSecurityEvent } from '../security-events/emit';

/**
 * An account created without an e-mail address (first sign-in by wallet, by
 * Telegram, or by a sign-in provider that vouches for none) has no contact
 * anybody proved. Like a password account with an unverified address
 * (verified-email.ts) it is a sign-in at this server only, until it has
 * added an address and verified it: no authorization code, consent, device
 * approval or token pair.
 *
 * Who is held: an account with no address, created at or after
 * SIGNUP_REQUIRE_EMAIL_SINCE, while SIGNUP_REQUIRE_EMAIL_FOR_TOKENS is on.
 * Who is not, and why:
 *  - an account created before that moment: it was given what it holds
 *    under the earlier rule, and nothing is taken from it;
 *  - an account an organisation's own identity provider signs in (SAML):
 *    the tenant vouches for it, as for a SCIM-provisioned member;
 *  - everybody, while the moment is not set: the server writes it the first
 *    time it runs with the rule on (EmailRequirementService), and every
 *    account that exists then was created before it.
 */
export const REQUIRE_EMAIL_FOR_TOKENS = 'SIGNUP_REQUIRE_EMAIL_FOR_TOKENS';
export const REQUIRE_EMAIL_SINCE = 'SIGNUP_REQUIRE_EMAIL_SINCE';

/** The reason code of the refusal in the security events; never sent to the caller. */
export const EMAIL_MISSING_REASON = 'email_missing';

const DESCRIPTION = 'An e-mail address must be added and verified first';
/** Identities of an organisation's own SAML connection (saml.service.ts). */
const TENANT_IDENTITY_PREFIX = 'saml:';

interface RequirementReader {
  flag(key: string): boolean;
  value?(key: string, fallback?: string): string;
}

export interface MaybeWithoutEmail {
  id?: string | null;
  email?: string | null;
  createdAt?: Date | null;
}

export interface TenantIdentityLookup {
  oAuthIdentity: {
    findFirst(args: {
      where: { userId: string; provider: { startsWith: string } };
      select: { id: true };
    }): Promise<unknown>;
  };
}

/** The moment the rule applies from, or null when it is off, unset or unreadable. */
export function emailRequiredSince(settings?: RequirementReader | null): Date | null {
  if (!settings?.flag(REQUIRE_EMAIL_FOR_TOKENS)) return null;
  const raw = settings.value?.(REQUIRE_EMAIL_SINCE)?.trim();
  if (!raw) return null;
  const since = new Date(raw);
  return Number.isNaN(since.getTime()) ? null : since;
}

/**
 * No address, and created at or after the moment. An account whose creation
 * time the caller did not load is not held: the rule takes nothing from an
 * account it cannot show to be new.
 */
export function createdWithoutEmail(
  user: MaybeWithoutEmail | null | undefined,
  since: Date,
): boolean {
  return !!user && !user.email && user.createdAt instanceof Date && user.createdAt >= since;
}

/** Whether the account is held until it adds and verifies an address. */
export async function heldWithoutEmail(
  prisma: TenantIdentityLookup,
  settings: RequirementReader | null | undefined,
  user: MaybeWithoutEmail | null | undefined,
): Promise<boolean> {
  const since = emailRequiredSince(settings);
  if (!since || !createdWithoutEmail(user, since) || !user?.id) return false;
  const tenant = await prisma.oAuthIdentity.findFirst({
    where: { userId: user.id, provider: { startsWith: TENANT_IDENTITY_PREFIX } },
    select: { id: true },
  });
  return !tenant;
}

function recordRefusal(userId: string, at: 'authorization' | 'token'): void {
  emitSecurityEvent({
    event: 'token.refused',
    reason: EMAIL_MISSING_REASON,
    subjectUserId: userId,
    actor: { kind: 'person', userId },
    details: { at },
  });
}

/** RFC 6749 §4.1.2.1: no code, consent or device approval for this account yet. */
export async function refuseAuthorizationWithoutEmail(
  prisma: TenantIdentityLookup,
  settings: RequirementReader | null | undefined,
  user: MaybeWithoutEmail | null | undefined,
): Promise<void> {
  if (!(await heldWithoutEmail(prisma, settings, user))) return;
  recordRefusal(user!.id!, 'authorization');
  throw new ForbiddenException({ error: 'access_denied', error_description: DESCRIPTION });
}

/** The same at the token endpoint: a code or refresh token it got earlier buys nothing. */
export async function refuseTokenWithoutEmail(
  prisma: TenantIdentityLookup,
  settings: RequirementReader | null | undefined,
  user: MaybeWithoutEmail | null | undefined,
): Promise<void> {
  if (!(await heldWithoutEmail(prisma, settings, user))) return;
  recordRefusal(user!.id!, 'token');
  throw new BadRequestException({ error: 'access_denied', error_description: DESCRIPTION });
}
