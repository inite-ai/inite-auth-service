import { isAccountDisabled, type AccountStateRow } from '../account/account-state';

/** What a password sign-up left behind; never told to the caller (the answer is the same for all). */
export interface PasswordSignup {
  /** The unverified account the verification mail is for, if there is one. */
  userId: string | null;
  /** This call created the account, so this caller chose its password. */
  own: boolean;
  /** A verified account has the address: its owner is told by mail. */
  verifiedOwner: boolean;
}

/**
 * The address already has an account. Nothing about it changes: the
 * password just typed is not stored. An account still waiting for its
 * address gets the verification mail again; a verified owner is told by
 * mail that they have an account; a disabled account gets nothing.
 */
export function signupForExistingAddress(
  existing: AccountStateRow & { id: string; emailVerified: boolean },
): PasswordSignup {
  if (isAccountDisabled(existing)) return { userId: null, own: false, verifiedOwner: false };
  if (existing.emailVerified) return { userId: null, own: false, verifiedOwner: true };
  return { userId: existing.id, own: false, verifiedOwner: false };
}
