import type { SignInDoor } from '../../security-events/catalogue';

/**
 * What the session of a browser holds between the two steps of a sign-in:
 * the account whose first factor succeeded, how and at which door, until
 * when the second may follow, and where the sign-in goes on afterwards.
 */
export interface PendingSecondStep {
  userId: string;
  amr: string[];
  door: SignInDoor;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** A passkey ceremony without user verification stood behind the first factor (epoch ms). */
  passkeyAt?: number;
  /** The /authorize request the door itself carried (a mailed link, a reset link). */
  oauthParams?: unknown;
  /** Where a redirect door was sending the browser. */
  returnTo?: string;
}
