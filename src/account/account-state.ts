import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { refusal } from '../common/problem/refusal';
import { tokenRefusal } from '../security-events/token-refusal';

/**
 * Whether an account may be used at all.
 *
 * A disabled account is refused on every sign-in method and every token
 * path, and nothing its holder can do lifts the state: only an operator
 * enables it again (AccountStateService). Three markers mean disabled:
 *
 *  - `disabledAt` is set — the state an operator sets;
 *  - `passwordHash` starts with `!banned-` — the marker written by hand
 *    before the column existed; migration 0037 copies it into `disabledAt`,
 *    and it keeps counting here for a row marked the old way afterwards;
 *  - an administrative lock: `lockoutUntil` in the future that the
 *    wrong-password backoff did not set.
 *
 * The wrong-password backoff (LoginSecurityService: at most 24 hours, always
 * with `failedLoginCount` at 5 or more) is NOT this state. It holds the
 * password door only; were it to close every door, anybody who can type an
 * address could keep its owner out of a passkey or code sign-in.
 */
export const BANNED_HASH_PREFIX = '!banned-';

/** LoginSecurityService locks from the fifth miss on, for at most a day. */
const BACKOFF_FIRST_LOCK = 5;
const BACKOFF_LONGEST_MS = 25 * 60 * 60 * 1000;

export interface AccountStateRow {
  disabledAt?: Date | null;
  passwordHash?: string | null;
  lockoutUntil?: Date | null;
  failedLoginCount?: number | null;
}

/** The columns `isAccountDisabled` reads; select all four or none. */
export const ACCOUNT_STATE_SELECT = {
  disabledAt: true,
  passwordHash: true,
  lockoutUntil: true,
  failedLoginCount: true,
} as const;

export function hasBanMarker(user: AccountStateRow | null | undefined): boolean {
  return typeof user?.passwordHash === 'string' && user.passwordHash.startsWith(BANNED_HASH_PREFIX);
}

/** A lock an operator (or an incident script) set, as opposed to the backoff's. */
export function isAdministrativeLock(
  user: AccountStateRow | null | undefined,
  now: Date = new Date(),
): boolean {
  const until = user?.lockoutUntil;
  if (!until || until <= now) return false;
  const fromBackoff =
    (user.failedLoginCount ?? 0) >= BACKOFF_FIRST_LOCK &&
    until.getTime() - now.getTime() <= BACKOFF_LONGEST_MS;
  return !fromBackoff;
}

export function isAccountDisabled(
  user: AccountStateRow | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!user) return false;
  return !!user.disabledAt || hasBanMarker(user) || isAdministrativeLock(user, now);
}

/** Sign-in paths: the same answer a wrong credential gets, so nothing is told. */
export const accountDisabled = (): UnauthorizedException =>
  refusal(new UnauthorizedException('Invalid credentials'), 'bad_credentials', 'account_disabled');

/** RFC 6749 §5.2, at the token endpoint: nothing a disabled account holds is a grant. */
export const accountDisabledNoGrant = (): BadRequestException =>
  tokenRefusal(
    new BadRequestException({
      error: 'invalid_grant',
      error_description: 'The grant is no longer valid',
    }),
    { reason: 'account_disabled' },
  );

/** Throws on a row that is disabled. The row must carry ACCOUNT_STATE_SELECT. */
export function assertAccountActive(user: AccountStateRow | null | undefined): void {
  if (isAccountDisabled(user)) throw accountDisabled();
}

interface StateLookup {
  user: {
    findUnique(args: {
      where: { id: string };
      select: typeof ACCOUNT_STATE_SELECT;
    }): Promise<AccountStateRow | null>;
  };
}

/**
 * The one query for a path that holds only a user id (authorization code,
 * consent, device approval, a session handed over by another module).
 */
export async function refuseDisabledAccount(prisma: StateLookup, userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: ACCOUNT_STATE_SELECT,
  });
  assertAccountActive(user);
}
