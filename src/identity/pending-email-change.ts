import * as crypto from 'crypto';

/**
 * Pending e-mail change state, as surfaced to the account UI.
 *
 * The change is parked in three columns of `users` by IdentityEmailService
 * until the new address is proven: the address, when the request lapses, and
 * the SHA-256 of the mailed token. The token itself exists only in the mail,
 * so neither the account's own profile nor a reader of the table can
 * complete a change.
 */
export interface PendingEmailChange {
  newEmail: string;
  expiresAt: string;
}

interface PendingColumns {
  pendingEmail?: string | null;
  pendingEmailExpires?: Date | null;
}

/** What is stored for a mailed token: its SHA-256, hex. */
export function mailedTokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * The public shape, or null when there is no pending change or it has lapsed
 * (showing a dead request as active would invite the user to wait for a mail
 * that can no longer be redeemed).
 */
export function readPendingEmailChange(user: PendingColumns | null | undefined): PendingEmailChange | null {
  const newEmail = user?.pendingEmail;
  const expires = user?.pendingEmailExpires;
  if (!newEmail || !(expires instanceof Date)) return null;
  if (Number.isNaN(expires.getTime()) || expires < new Date()) return null;
  return { newEmail, expiresAt: expires.toISOString() };
}
