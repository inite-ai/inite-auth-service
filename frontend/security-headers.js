/**
 * Response headers for every page of the sign-in UI (next.config.js).
 *
 * - `frame-ancestors 'none'` + `X-Frame-Options: DENY`: the sign-in, consent,
 *   device-approval, account and admin pages are never shown inside another
 *   site's frame. The one exception is /embed/*, the iframe login, which
 *   keeps the content policy but may be framed.
 * - `script-src`: this origin and Telegram's login widget, nothing else.
 *   'unsafe-inline' stays because the pages are prerendered and Next.js
 *   boots them with inline scripts; a per-request nonce would need every
 *   page rendered on demand.
 * - `base-uri 'none'`, `object-src 'none'`, `form-action 'self'`: no <base>
 *   hijack, no plugins, no form posting credentials to another site.
 * - `Referrer-Policy: same-origin`: the OAuth parameters in these pages'
 *   URLs are not sent on to a client's logo, policy or terms host.
 *
 * Held by test/frontend-security-headers.spec.ts.
 */
function contentSecurityPolicy({ framable, dev }) {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''} https://telegram.org`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' https: wss:${dev ? ' http: ws:' : ''}`,
    "frame-src 'self' https://oauth.telegram.org https://telegram.org",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ]
  if (!framable) directives.push("frame-ancestors 'none'")
  return directives.join('; ')
}

function headersFor({ framable, dev }) {
  const headers = [
    { key: 'Content-Security-Policy', value: contentSecurityPolicy({ framable, dev }) },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'same-origin' },
  ]
  if (!framable) headers.push({ key: 'X-Frame-Options', value: 'DENY' })
  return headers
}

/** The `headers()` value for next.config.js. */
function securityHeaderRules(dev = process.env.NODE_ENV !== 'production') {
  return [
    // Everything except the iframe login.
    { source: '/((?!embed/).*)', headers: headersFor({ framable: false, dev }) },
    { source: '/embed/:path*', headers: headersFor({ framable: true, dev }) },
  ]
}

module.exports = { securityHeaderRules }
