/**
 * The second step of a sign-in, for an account with two-step sign-in on.
 *
 * A door (password, code, link, wallet, passkey without verification, reset)
 * that succeeded for such an account answers `{ mfa_required: true }` with no
 * token: the server keeps the pending step in this browser's session, and the
 * page at SECOND_STEP_PATH asks for the code. Doors that end in a redirect
 * (a social sign-in, SAML, Telegram) are sent to that page by the server.
 */
import {
  OAuthParams,
  buildAuthorizeUrl,
  buildConsentUrl,
  buildLoginUrl,
  buildPassthroughHref,
  extractOAuthParams,
  isOAuthFlow,
} from './oauthHelpers'
import { afterSignInPath } from './return-to'

export const SECOND_STEP_PATH = '/login/second-step'

/** Did a door answer that the second step is still owed? */
export function owesSecondStep(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { mfa_required?: unknown }).mfa_required === true
  )
}

/**
 * Leave for the second-step page, keeping the /authorize request this page
 * was opened with.
 */
export function goToSecondStep(): void {
  const params = extractOAuthParams(new URLSearchParams(window.location.search))
  window.location.href = buildPassthroughHref(SECOND_STEP_PATH, params)
}

/** What the completed second step answers. */
export interface SecondStepDone {
  access_token: string
  user?: { id?: string }
  /** The /authorize request the first factor itself carried (a mailed link, a reset link). */
  oauth_params?: OAuthParams | null
  /** Where a redirect door was sending the browser. */
  return_to?: string | null
}

/** `return_to` only when it stays on this site: a path, never another origin. */
function ownPath(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw, window.location.origin)
    return url.origin === window.location.origin ? url.pathname + url.search : null
  } catch {
    return null
  }
}

/**
 * Where the sign-in goes on, exactly as the first-factor door would have
 * continued: the redirect door's own target; the /authorize request stored
 * with a link; the request this page carries; or the account page.
 */
export function afterSecondStep(done: SecondStepDone, page: OAuthParams): string {
  const back = ownPath(done.return_to)
  if (back) return back
  const stored = done.oauth_params
  if (stored?.clientId) {
    return stored.redirectUri && stored.codeChallenge
      ? buildAuthorizeUrl(stored)
      : buildLoginUrl(stored)
  }
  return isOAuthFlow(page) ? buildConsentUrl(page) : afterSignInPath()
}
