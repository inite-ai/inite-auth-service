const createMDX = require('@next/mdx')

/**
 * Response headers for every page of the sign-in UI.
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
 * Kept in this file, not a module beside it: the production image copies
 * next.config.js alone. Held by test/frontend-security-headers.spec.ts.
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

/** The `headers()` value below. */
function securityHeaderRules(dev = process.env.NODE_ENV === 'development') {
  return [
    // Everything except the iframe login.
    { source: '/((?!embed/).*)', headers: headersFor({ framable: false, dev }) },
    { source: '/embed/:path*', headers: headersFor({ framable: true, dev }) },
  ]
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Treat .mdx files as page sources so app/docs/<slug>/page.mdx works
  // without an extra wrapper component per page.
  pageExtensions: ['ts', 'tsx', 'mdx'],
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002',
  },
  // CSP, frame-ancestors, X-Frame-Options, Referrer-Policy on every page.
  async headers() {
    return securityHeaderRules()
  },
  async rewrites() {
    // In production, proxy /admin/* API calls directly to the backend container
    // so they don't need to be exposed via Traefik
    const backendUrl = process.env.BACKEND_URL || 'http://auth-service:3002'
    return [
      {
        source: '/admin/:path*',
        has: [
          {
            type: 'header',
            key: 'content-type',
            value: 'application/json',
          },
        ],
        destination: `${backendUrl}/admin/:path*`,
      },
      {
        // Fallback: proxy any /admin/ request with Authorization header
        source: '/admin/:path*',
        has: [
          {
            type: 'header',
            key: 'authorization',
          },
        ],
        destination: `${backendUrl}/admin/:path*`,
      },
    ]
  },
}

const withMDX = createMDX({
  // No remark/rehype plugins yet — start with raw markdown + code fences.
  // Add `remark-gfm` for tables / strikethrough if a page needs it.
})

module.exports = withMDX(nextConfig)
