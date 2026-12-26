/**
 * The only ways this app turns a URL it was handed into a navigation or a link.
 *
 * A value from the query string, from a client's registration or from an API
 * answer is never assigned to `window.location` or put in an `href`/`src` as
 * it is: `javascript:`, `data:`, `vbscript:`, `file:` and `blob:` URLs run or
 * read things on this origin. Everything goes through one of these.
 *
 * No imports: the file is unit-tested from the backend suite
 * (test/frontend-safe-url.spec.ts).
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost'])

function parseAbsolute(raw: unknown): URL | null {
  if (typeof raw !== 'string' || !raw) return null
  // A URL parser strips leading control characters and whitespace, so
  // "\tjavascript:" would otherwise be judged by what is left.
  if (/[\u0000-\u0020\u007f]/.test(raw)) return null
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

/**
 * A redirect back to an OAuth client: `https:`, or `http:` on a loopback
 * address (native apps, RFC 8252 §7.3). Null for anything else.
 */
export function safeRedirectUrl(raw: unknown): string | null {
  const url = parseAbsolute(raw)
  if (!url || url.username || url.password) return null
  if (url.protocol === 'https:') return url.toString()
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return url.toString()
  return null
}

/** Leave for an OAuth client's redirect URI, or throw: never a silent fallback. */
export function navigateToClient(raw: unknown): void {
  const target = safeRedirectUrl(raw)
  if (!target) throw new Error('Refusing to redirect: the address is not an allowed redirect URI')
  window.location.href = target
}

/** A link or image a client supplied (logo, privacy policy, terms): `https:` only. */
export function safeExternalHref(raw: unknown): string | null {
  const url = parseAbsolute(raw)
  if (!url || url.protocol !== 'https:' || url.username || url.password) return null
  return url.toString()
}

/**
 * The logo of one of the deployment's own applications, or null. A client
 * that registered itself (`dcr_*`, or a URL as its id) chose its image and
 * the host it is on: no page of this app loads it, the admin included.
 */
export function ownClientLogo(client: {
  clientId: string
  firstParty?: boolean | null
  logoUrl?: string | null
}): string | null {
  if (client.firstParty !== true || /^(dcr_|https?:\/\/)/i.test(client.clientId)) return null
  return safeExternalHref(client.logoUrl)
}
