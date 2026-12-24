import type { NextFunction, Request, Response } from 'express';
import * as signature from 'cookie-signature';

/**
 * The name of Auth's own session cookie.
 *
 * `__Host-` makes the browser accept the cookie only when it is Secure, has
 * Path=/ and no Domain, i.e. only when this exact host set it. Auth lives
 * next to many product subdomains; without the prefix any of them could set
 * a cookie of the same name for the parent domain and have the browser send
 * it here.
 */
export const SESSION_COOKIE = '__Host-inite.sid';
/** The name used before the prefix; read only to carry signed-in sessions over. */
export const LEGACY_SESSION_COOKIE = 'inite.sid';
export const EMBED_SESSION_COOKIE = 'inite.sid.embed';

export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** HttpOnly, Secure, SameSite=Lax, Path=/, no Domain: what `__Host-` requires. */
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  maxAge: SESSION_MAX_AGE_MS,
  path: '/',
} as const;

function cookieValue(header: string, name: string): string | null {
  for (const part of header.split(';')) {
    const pair = part.trim();
    if (pair.startsWith(`${name}=`)) return pair.slice(name.length + 1);
  }
  return null;
}

/**
 * The rename without signing anyone out. Mounted before the session
 * middleware: a browser that still holds only the old cookie has its value
 * presented under the new name, so the same session loads. A browser that
 * already has the new cookie is never affected by an old-named one.
 *
 * Remove this and {@link completeLegacyAdoption} once the old cookies have
 * expired (SESSION_MAX_AGE_MS after the release that renamed the cookie).
 */
export function adoptLegacySessionCookie(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.cookie ?? '';
  const legacy = cookieValue(header, LEGACY_SESSION_COOKIE);
  if (legacy === null) return next();
  if (cookieValue(header, SESSION_COOKIE) === null) {
    req.headers.cookie = `${header}; ${SESSION_COOKIE}=${legacy}`;
    res.locals.legacySessionCookie = true;
  } else {
    // The new cookie is the session; the old name is only tidied away.
    res.clearCookie(LEGACY_SESSION_COOKIE, { path: '/' });
  }
  next();
}

/**
 * Mounted after the session middleware, for a session loaded from the old
 * name. A signed-in session is re-issued under the new name at once (same
 * session id, nobody is signed out) and the old cookie is cleared. A session
 * nobody is signed in to is dropped instead of carried over: it holds
 * nothing, and an old-named cookie is exactly what another host under the
 * parent domain could have set.
 */
export function completeLegacyAdoption(sessionSecret: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!res.locals.legacySessionCookie) return next();
    res.clearCookie(LEGACY_SESSION_COOKIE, { path: '/' });
    if (req.session?.userId) {
      res.cookie(SESSION_COOKIE, 's:' + signature.sign(req.sessionID, sessionSecret), SESSION_COOKIE_OPTIONS);
      return next();
    }
    if (!req.session) return next();
    req.session.regenerate(() => next());
  };
}

/** Sign-out: every name a session of this server may be held under. */
export function clearSessionCookies(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { path: '/', secure: true, httpOnly: true, sameSite: 'lax' });
  res.clearCookie(LEGACY_SESSION_COOKIE, { path: '/' });
  res.clearCookie(EMBED_SESSION_COOKIE, { path: '/', secure: true, httpOnly: true, sameSite: 'none' });
}
