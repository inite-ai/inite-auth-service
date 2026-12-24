import type { SessionData } from 'express-session';
import { PASSKEY_AMR } from '../operator-assurance';

/**
 * What a first-party session says about how it was authenticated: its `amr`
 * and, when a passkey ceremony stands behind it, when that was.
 *
 * The ceremony counts only for the account that performed it and only while
 * the session still says `fido`: several sign-in paths bind a new user or a
 * new `amr` to the session in place, and neither may inherit a ceremony.
 */
export function sessionAuthn(session: Partial<SessionData> | null | undefined): {
  amr: string[];
  passkeyAt?: Date;
} {
  const amr: string[] = Array.isArray(session?.amr) ? session.amr : [];
  const passkey = session?.passkeyAuth;
  if (
    !passkey ||
    !session?.userId ||
    passkey.userId !== session.userId ||
    typeof passkey.at !== 'number' ||
    !amr.includes(PASSKEY_AMR)
  ) {
    return { amr };
  }
  return { amr, passkeyAt: new Date(passkey.at * 1000) };
}
