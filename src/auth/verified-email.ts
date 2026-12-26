import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  emailRequiredSince,
  refuseAuthorizationWithoutEmail,
  type TenantIdentityLookup,
} from './email-required';
import { tokenRefusal } from '../security-events/token-refusal';

/**
 * An account that signed up with a password proved nothing about the address
 * it typed. Until the address is verified it is a sign-in at this server
 * only: enough to see "verify your e-mail", ask for the mail again, verify
 * and sign out. It gets no authorization code, consent, device approval or
 * token pair — and so no agent, which is only ever created for a token.
 *
 * Who is held: an account that has an e-mail, has not verified it, and has a
 * password. Who is not, and why:
 *  - e-mail code, sign-in link, passkey sign-up, SAML: the account is created
 *    or marked verified by the sign-in itself;
 *  - a federated provider: an existing account is only matched on an address
 *    the provider asserts as verified, and a new one carries the provider's
 *    assertion — it has no password here;
 *  - wallet-only accounts: no e-mail to verify here; they are held by the
 *    rule next to this one until they add one (email-required.ts), at the
 *    same valves. A Telegram-only account is held by neither: the bot's
 *    signature proved the Telegram user (email-required.ts);
 *  - SCIM-provisioned and invited members: no password until they set one
 *    through a mailed link or sign in by one of the paths above;
 *  - machine clients (client_credentials): no user at all.
 *
 * REQUIRE_VERIFIED_EMAIL (Admin → Settings) turns the rule off; it is on
 * when unset, and on when a caller has no settings to ask.
 */
export const REQUIRE_VERIFIED_EMAIL = 'REQUIRE_VERIFIED_EMAIL';

const DESCRIPTION = 'The e-mail address must be verified first';

export interface MaybeUnverifiedUser {
  email?: string | null;
  emailVerified?: boolean | null;
  passwordHash?: string | null;
  createdAt?: Date | null;
}

interface FlagReader {
  flag(key: string): boolean;
  value?(key: string, fallback?: string): string;
}

export function verifiedEmailRequired(settings?: FlagReader | null): boolean {
  return settings ? settings.flag(REQUIRE_VERIFIED_EMAIL) : true;
}

export function hasUnverifiedPasswordEmail(user: MaybeUnverifiedUser | null | undefined): boolean {
  return !!user && !!user.email && !!user.passwordHash && user.emailVerified !== true;
}

/** RFC 6749 §4.1.2.1: no code, consent or device approval for this account yet. */
export const emailUnverifiedDenied = (): ForbiddenException =>
  new ForbiddenException({ error: 'access_denied', error_description: DESCRIPTION });

/** At the token endpoint (RFC 8628 §3.5 names `access_denied` there). */
export const emailUnverifiedNoToken = (): BadRequestException =>
  tokenRefusal(
    new BadRequestException({ error: 'access_denied', error_description: DESCRIPTION }),
    { reason: 'email_unverified' },
  );

/** Throws at the token endpoint when the user is held. */
export function refuseUnverifiedToken(
  settings: FlagReader | null | undefined,
  user: MaybeUnverifiedUser | null | undefined,
): void {
  if (verifiedEmailRequired(settings) && hasUnverifiedPasswordEmail(user)) throw emailUnverifiedNoToken();
}

interface UserLookup {
  user: {
    findUnique(args: {
      where: { id: string };
      select: { email: true; emailVerified: true; passwordHash: true; createdAt: true };
    }): Promise<MaybeUnverifiedUser | null>;
  };
}

/**
 * The one query the code, consent and device valves share, for both rules:
 * an unverified password account, and an account that has no address yet
 * (email-required.ts).
 */
export async function refuseUnverifiedEmail(
  prisma: UserLookup & TenantIdentityLookup,
  settings: FlagReader | null | undefined,
  userId: string,
): Promise<void> {
  const verified = verifiedEmailRequired(settings);
  if (!verified && !emailRequiredSince(settings)) return;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true, passwordHash: true, createdAt: true },
  });
  if (verified && hasUnverifiedPasswordEmail(user)) throw emailUnverifiedDenied();
  await refuseAuthorizationWithoutEmail(prisma, settings, user && { ...user, id: userId });
}
