/**
 * Which browser origins may call this API with credentials.
 *
 * Only an origin on the allow-list (the first-party origins of registered,
 * non-self-registered clients and the sign-in UI: oauth-origins.service.ts)
 * is answered with `Access-Control-Allow-Origin`, and then with that exact
 * origin: never `*`, never a reflection of whatever was sent. The literal
 * origin `null` (sandboxed frames, `data:` and `file:` pages) is refused even
 * if a mis-registered client put it on the list. A request with no `Origin`
 * header is not a cross-origin browser request and gets no CORS headers.
 */
export function isCorsOriginAllowed(origin: string | undefined, allowed: ReadonlySet<string>): boolean {
  if (!origin) return true;
  if (origin === 'null' || origin === '*') return false;
  return allowed.has(origin);
}

/** The rest of the policy: fixed methods and request headers, credentials on. */
export const CORS_OPTIONS = {
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
} as const;
