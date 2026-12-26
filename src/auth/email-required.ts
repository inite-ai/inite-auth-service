import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { emitSecurityEvent } from '../security-events/emit';
import { tokenRefusal } from '../security-events/token-refusal';
import { TELEGRAM_PROVIDER } from './telegram/contracts/telegram-provider';

/**
 * An account created without an e-mail address (first sign-in by wallet, or
 * by a sign-in provider that vouches for none) has no contact anybody
 * proved. Like a password account with an unverified address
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
 *  - an account with a Telegram identity: the identity is only ever written
 *    for a Telegram user whose Mini App initData or Login Widget answer
 *    verified against a bot's token (telegram-signature.ts), so the account
 *    has a contact somebody proved, the Telegram account. A Mini App has no
 *    screen of this server's where an address could be asked for, and the
 *    products that sign people in that way would otherwise get no code for
 *    a new person. How many such accounts an hour may be created is capped
 *    with the other accounts without an address
 *    (SIGNUP_NO_EMAIL_HOURLY_LIMIT);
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

/**
 * A linked sign-in that stands for a proven contact: an organisation's SAML
 * connection, or a Telegram user a bot's signature proved. The one filter
 * for the rule here and for the hourly removal of accounts it holds
 * (unverified-accounts.service.ts).
 */
interface VouchedIdentityFilter {
  OR: [{ provider: { startsWith: string } }, { provider: string }];
}
export const VOUCHED_IDENTITY: VouchedIdentityFilter = {
  OR: [{ provider: { startsWith: TENANT_IDENTITY_PREFIX } }, { provider: TELEGRAM_PROVIDER }],
};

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
      where: { userId: string } & VouchedIdentityFilter;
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
  const vouched = await prisma.oAuthIdentity.findFirst({
    where: { userId: user.id, ...VOUCHED_IDENTITY },
    select: { id: true },
  });
  return !vouched;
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

/** The token endpoint's answer to an account that is held (RFC 8628 §3.5 names `access_denied` there). */
export const emailMissingNoToken = (): BadRequestException =>
  new BadRequestException({ error: 'access_denied', error_description: DESCRIPTION });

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
  // Its event is the one above: the token endpoint writes no second one.
  throw tokenRefusal(emailMissingNoToken(), {
    reason: EMAIL_MISSING_REASON,
    userId: user!.id!,
    recorded: true,
  });
}
