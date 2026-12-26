import type { NextFunction, Request, Response } from 'express';

/**
 * Ending an account's browser sessions.
 *
 * Sessions live in the session store keyed by session id, with no index by
 * account, so "destroy every session of this account" is a moment in time
 * instead: a session that was authenticated before the account's cutoff is
 * destroyed the next time it is presented. Every path that binds an account
 * to a session stamps `authAt`; a session without the stamp predates the
 * rule and counts as older than any cutoff.
 *
 * Set when an account is disabled or locked by an operator, when its
 * password is reset or changed, when its e-mail address changes, and when
 * credentials are removed from it.
 */
const KEY = (userId: string): string => `session:cutoff:${userId}`;
/** Longer than a session can stay alive without a request (7 days, rolling). */
const CUTOFF_TTL_SECONDS = 400 * 24 * 60 * 60;

interface CutoffStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export async function cutSessions(
  redis: CutoffStore,
  userId: string,
  at = Date.now(),
): Promise<void> {
  await redis.set(KEY(userId), String(at), CUTOFF_TTL_SECONDS);
}

/**
 * When the account's sessions were last ended, in ms, or null. Throws when
 * the store cannot be read: the caller decides what an unknown cutoff means.
 */
export async function sessionCutoff(
  redis: Pick<CutoffStore, 'get'>,
  userId: string,
): Promise<number | null> {
  const raw = await redis.get(KEY(userId));
  if (raw === null) return null;
  const cutoff = Number(raw);
  return Number.isFinite(cutoff) ? cutoff : Number.POSITIVE_INFINITY;
}

/** The stamp every session-binding path writes next to `userId`. */
export function stampSession(session: { authAt?: number }): void {
  session.authAt = Date.now();
}

/**
 * After `cutSessions` for an account: the session of this request, when it is
 * that account's, is stamped anew and so is the one session that survives.
 */
export async function keepSession(req: Request, userId: string): Promise<void> {
  const session = req.session;
  if (!session || session.userId !== userId) return;
  stampSession(session);
  await new Promise<void>((resolve, reject) => {
    session.save((error: unknown) => (error ? reject(error) : resolve()));
  });
}

function destroy(req: Request): Promise<void> {
  return new Promise((resolve) => {
    req.session.destroy(() => resolve());
  });
}

/**
 * Runs after the session middleware. A store that cannot be read ends the
 * request's session rather than letting a cut one through.
 */
export function sessionCutoffMiddleware(redis: Pick<CutoffStore, 'get'>) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const session = req.session;
    if (!session?.userId) return next();
    let cutoff: number;
    try {
      const raw = await redis.get(KEY(session.userId));
      if (raw === null) return next();
      cutoff = Number(raw);
    } catch {
      cutoff = Number.POSITIVE_INFINITY;
    }
    if (!Number.isFinite(cutoff) || (session.authAt ?? 0) < cutoff) await destroy(req);
    next();
  };
}
