/**
 * OAuth flow helpers
 * Centralized OAuth redirect and code generation logic
 */
import { contextOf, problemText } from './problem-text'

export interface OAuthParams {
  clientId?: string | null
  redirectUri?: string | null
  scope?: string | null
  state?: string | null
  codeChallenge?: string | null
  codeChallengeMethod?: string | null
  /** OIDC nonce — replayed into the id_token, so it has to survive the hop. */
  nonce?: string | null
  /** Requested authentication assurance (OIDC acr_values / step-up). */
  acrValues?: string | null
  /** RFC 8707 resource indicator — binds the issued access-token audience. */
  resource?: string | null
  /** RFC 9396 raw `authorization_details` JSON (validated server-side). */
  authorizationDetails?: string | null
  /** OIDC ui_locales — the language the relying party was showing. */
  uiLocales?: string | null
  /**
   * OIDC login_hint — the email the client app expects (e.g. an invite's
   * address). Prefills the email field and nothing else: it is never sent as
   * proof of who anyone is.
   */
  loginHint?: string | null
  /**
   * The org the sign-in is for, by slug. A storefront's customer-lane client
   * signs its customers into this org (src/oauth/customer-lane.ts).
   */
  organization?: string | null
  /** The customer-lane marker ('1'): a storefront's customer, passwordless only. */
  customer?: string | null
  /**
   * OIDC max_age (seconds): how recent the sign-in must be. Carried so the
   * resumed request states it again; the server enforces it either way.
   */
  maxAge?: string | null
}

/**
 * Check if we're in an OAuth flow
 */
export function isOAuthFlow(params: OAuthParams): boolean {
  return !!(params.clientId && params.redirectUri)
}

/** Scope assumed when a resumed /authorize has none stashed alongside it. */
const DEFAULT_SCOPE = 'openid profile email offline_access'

/**
 * The one list of params that must survive every client-side hop of the flow
 * (/oauth/authorize -> /login -> /consent -> consent/request), as
 * [query key, OAuthParams key].
 *
 * Every builder below reads this list rather than spelling the params out, so
 * a param can no longer be carried by two hops and dropped by the third —
 * which is precisely how `resource` (RFC 8707) came to be honoured only in
 * flows that never showed a login screen.
 */
const PASSTHROUGH: ReadonlyArray<readonly [string, keyof OAuthParams]> = [
  ['client_id', 'clientId'],
  ['redirect_uri', 'redirectUri'],
  ['scope', 'scope'],
  ['state', 'state'],
  ['code_challenge', 'codeChallenge'],
  ['code_challenge_method', 'codeChallengeMethod'],
  ['nonce', 'nonce'],
  ['acr_values', 'acrValues'],
  ['resource', 'resource'],
  ['authorization_details', 'authorizationDetails'],
  ['ui_locales', 'uiLocales'],
  ['login_hint', 'loginHint'],
  ['organization', 'organization'],
  ['customer', 'customer'],
  ['max_age', 'maxAge'],
]

function applyPassthrough(url: URL, params: OAuthParams): void {
  for (const [queryKey, paramKey] of PASSTHROUGH) {
    const value = params[paramKey]
    if (value) url.searchParams.set(queryKey, value)
  }
}

/**
 * `path` plus every in-flight OAuth param, as a same-origin href. Used for the
 * login <-> register switch, the forgot-password link and the social-login
 * start links, which each used to spell out their own (shorter) list.
 */
export function buildPassthroughHref(path: string, params: OAuthParams): string {
  const url = new URL(path, 'http://passthrough.invalid')
  applyPassthrough(url, params)
  return url.pathname + url.search
}

/**
 * Build consent page URL with all OAuth params
 */
export function buildConsentUrl(params: OAuthParams): string {
  const url = new URL('/consent', window.location.origin)
  applyPassthrough(url, params)
  return url.pathname + url.search
}

/**
 * Build login page URL with OAuth params preserved
 */
export function buildLoginUrl(params: OAuthParams): string {
  // No `window`: the second-step page calls this while it renders on the server.
  return buildPassthroughHref('/login', params)
}

/**
 * Rebuild the /oauth/authorize request after an out-of-band login (magic
 * link, federated callback) has already established the session.
 *
 * Absolute URL: callers hand it straight to window.location.
 */
export function buildAuthorizeUrl(params: OAuthParams): string {
  const url = new URL('/oauth/authorize', window.location.origin)
  url.searchParams.set('response_type', 'code')
  applyPassthrough(url, {
    ...params,
    scope: params.scope || DEFAULT_SCOPE,
    codeChallengeMethod: params.codeChallengeMethod || 'S256',
  })
  return url.toString()
}

/** What the server says the consent screen should show (POST /v1/oauth/consent/request). */
export interface ConsentScreen {
  ticket: string
  client: {
    clientId: string
    name: string
    logoUrl?: string | null
    privacyPolicyUrl?: string | null
    termsOfServiceUrl?: string | null
    verified: boolean
    /** The host of the client_id URL, for a client that named itself by one. */
    host?: string | null
  }
  redirectHost: string | null
  /** An unverified application whose every redirect is a loopback address. */
  loopbackOnly: boolean
  resource: string | null
  scope: string
  /** Scopes not approved for this application before; empty when the server sent no split. */
  newScope: string
  /** Scopes an earlier approval already covers. */
  approvedScope: string
  authorizationDetails: string | null
}

export type ConsentAnswer =
  | { kind: 'redirect'; redirectTo: string }
  | { kind: 'ask'; screen: ConsentScreen }
  | { kind: 'login' }
  | { kind: 'step-up' }

/** A refusal the server explained; `message` is shown as text, never as markup or a link. */
class ConsentError extends Error {}

async function postConsent(path: string, accessToken: string, body: unknown): Promise<Response> {
  return fetch(`/v1/oauth/consent/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
    body: JSON.stringify(body),
  })
}

async function refusal(response: Response): Promise<ConsentAnswer> {
  const error = await response.json().catch(() => ({}))
  if (error.error === 'login_required') return { kind: 'login' }
  if (error.error === 'insufficient_user_authentication') return { kind: 'step-up' }
  // Said in the language of the page (lib/problem-text.ts); the page has its
  // own words for an answer that says nothing.
  throw new ConsentError(problemText(error, contextOf(response.status, response.headers, error)) ?? '')
}

/**
 * Put the request to the server. It validates it (client, redirect URI,
 * scope, resource, PKCE), decides whether there is anything to ask, and
 * answers with either the finished redirect or what to show plus a single-use
 * ticket. The page decides nothing and shows no button before this answers.
 */
export async function requestConsent(accessToken: string, params: OAuthParams): Promise<ConsentAnswer> {
  const response = await postConsent('request', accessToken, {
    clientId: params.clientId,
    redirectUri: params.redirectUri,
    scope: params.scope ?? undefined,
    state: params.state ?? undefined,
    codeChallenge: params.codeChallenge ?? undefined,
    codeChallengeMethod: params.codeChallengeMethod ?? undefined,
    nonce: params.nonce ?? undefined,
    acrValues: params.acrValues ?? undefined,
    resource: params.resource ?? undefined,
    authorizationDetails: params.authorizationDetails ?? undefined,
    organization: params.organization ?? undefined,
    customer: params.customer === '1' ? '1' : undefined,
    maxAge: params.maxAge ?? undefined,
  })
  if (!response.ok) return refusal(response)
  const data = await response.json()
  if (data.required === false) return { kind: 'redirect', redirectTo: data.redirect_to }
  return {
    kind: 'ask',
    screen: {
      ticket: data.ticket,
      client: data.client,
      redirectHost: data.redirect_host ?? null,
      loopbackOnly: data.loopback_only === true,
      resource: data.resource ?? null,
      scope: data.scope ?? '',
      newScope: typeof data.new_scope === 'string' ? data.new_scope : '',
      approvedScope: typeof data.approved_scope === 'string' ? data.approved_scope : '',
      authorizationDetails: data.authorization_details ?? null,
    },
  }
}

/** The person's answer, with the ticket. The server builds the redirect. */
export async function decideConsent(
  accessToken: string,
  ticket: string,
  decision: 'approve' | 'deny',
): Promise<ConsentAnswer> {
  const response = await postConsent('decision', accessToken, { ticket, decision })
  if (!response.ok) return refusal(response)
  const data = await response.json()
  return { kind: 'redirect', redirectTo: data.redirect_to }
}

/**
 * Extract OAuth params from URL search params
 */
export function extractOAuthParams(searchParams: Pick<URLSearchParams, 'get'>): OAuthParams {
  return {
    clientId: searchParams.get('client_id'),
    redirectUri: searchParams.get('redirect_uri'),
    scope: searchParams.get('scope'),
    state: searchParams.get('state'),
    codeChallenge: searchParams.get('code_challenge'),
    codeChallengeMethod: searchParams.get('code_challenge_method'),
    nonce: searchParams.get('nonce'),
    acrValues: searchParams.get('acr_values'),
    resource: searchParams.get('resource'),
    authorizationDetails: searchParams.get('authorization_details'),
    uiLocales: searchParams.get('ui_locales'),
    loginHint: searchParams.get('login_hint'),
    organization: searchParams.get('organization'),
    customer: searchParams.get('customer'),
    maxAge: searchParams.get('max_age'),
  }
}

/** One parsed RFC 9396 entry, plus the whole-list parse helper. */
export interface ParsedAuthorizationDetail {
  type: string
  locations?: string[]
  actions?: string[]
  [key: string]: unknown
}

/**
 * Best-effort parse of the raw `authorization_details` JSON for display.
 * Returns null on malformed input — the consent page then shows a warning
 * and does NOT forward the parameter (the backend would reject it anyway).
 */
export function parseAuthorizationDetails(
  raw: string | null | undefined,
): ParsedAuthorizationDetail[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    for (const entry of parsed) {
      if (typeof entry !== 'object' || entry === null) return null
      if (typeof (entry as { type?: unknown }).type !== 'string') return null
    }
    return parsed as ParsedAuthorizationDetail[]
  } catch {
    return null
  }
}



