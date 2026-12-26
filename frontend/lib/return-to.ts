/**
 * Where a sign-in that is not part of an OAuth request goes when it is done.
 *
 * A page of this site that needs a session sends the person to
 * `/login?return=<its own path>` (the device approval page does). The path
 * is kept for the length of the sign-in, across the detours a sign-in takes
 * (login <-> register, a password reset, a link opened from the mail in
 * another tab), and is used once.
 *
 * Only ever a path on this site from the short list below: never a URL, so
 * a link somebody else made cannot send a signed-in person elsewhere.
 */
const KEY = 'inite.return'
const TTL_MS = 30 * 60 * 1000
const ALLOWED = [/^\/device(\?[\w=&%.~+-]*)?$/, /^\/account(\/[\w/-]*)?(\?[\w=&%.~+-]*)?$/]
const DEFAULT = '/account'

function allowed(path: unknown): path is string {
  return typeof path === 'string' && path.length < 512 && ALLOWED.some((shape) => shape.test(path))
}

/** Called by the sign-in screen: remember `?return=` of its own URL, if it is one of ours. */
export function rememberReturn(search: Pick<URLSearchParams, 'get'>): void {
  const path = search.get('return')
  if (!allowed(path)) return
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ path, at: Date.now() }))
  } catch {
    /* storage is off: the sign-in ends on the account page */
  }
}

/** The path to go to now that the person is signed in. Reading it uses it up. */
export function afterSignInPath(): string {
  try {
    const raw = window.localStorage.getItem(KEY)
    if (!raw) return DEFAULT
    window.localStorage.removeItem(KEY)
    const saved = JSON.parse(raw) as { path?: unknown; at?: unknown }
    const fresh = typeof saved.at === 'number' && Date.now() - saved.at < TTL_MS
    return fresh && allowed(saved.path) ? saved.path : DEFAULT
  } catch {
    return DEFAULT
  }
}
