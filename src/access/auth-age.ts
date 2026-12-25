import type { Request } from 'express';

/**
 * When the caller last proved who they are, as far as this request shows.
 *
 *  - The browser session of the same account: when the account was bound to
 *    it, which every sign-in and every confirmation (passkey step-up, an
 *    e-mailed code) stamps (session-cutoff.ts `authAt`).
 *  - The first-party token: the passkey ceremony it states (`amr` + `auth_time`).
 *
 * The later of the two. A token says nothing else about when the person
 * signed in (the session hands out a new one on request), so a bearer token
 * with no session and no passkey ceremony has no known time.
 */
export function lastAuthenticatedAt(req: Request): Date | null {
  const user = req.user as { userId?: string; passkeyAt?: Date | null } | undefined;
  if (!user?.userId) return null;
  const session = req.session as { userId?: string; authAt?: unknown } | undefined;
  const fromSession =
    session?.userId === user.userId && typeof session.authAt === 'number' ? session.authAt : 0;
  const fromToken = user.passkeyAt instanceof Date ? user.passkeyAt.getTime() : 0;
  const latest = Math.max(fromSession, Number.isFinite(fromToken) ? fromToken : 0);
  return latest > 0 ? new Date(latest) : null;
}
