/**
 * The closed catalogue of problem codes: what a caller of this server's own
 * API (everything that is not an OAuth, OIDC or SCIM protocol endpoint) may
 * read in the `code` member of an RFC 9457 problem document.
 *
 * A code is what the CALLER may know. Where two cases must look the same
 * from outside (an unknown account and a wrong password; an address that is
 * refused for being disposable and one no mail can reach) they share one
 * code here; which of the two it was is an internal reason
 * (refusal-reasons.ts) and goes only into the security event.
 */
export const PROBLEM_CODES = {
  validation_failed: { status: 400, summary: 'Validation failed' },
  invalid_request: { status: 400, summary: 'Invalid request' },
  /** A code, link or token that was mailed or issued and does not work (any more). */
  invalid_code: { status: 400, summary: 'Invalid or expired code' },
  /** A passkey assertion or a wallet signature that did not verify. */
  proof_failed: { status: 400, summary: 'Proof not accepted' },
  password_breached: { status: 400, summary: 'Password found in a breach' },
  /** No account is created for, or moved to, this address. */
  blocked_domain: { status: 400, summary: 'Address not accepted' },
  email_unverified: { status: 400, summary: 'E-mail address not verified' },
  bad_credentials: { status: 401, summary: 'Invalid credentials' },
  unauthenticated: { status: 401, summary: 'Authentication required' },
  insufficient_user_authentication: { status: 401, summary: 'Recent sign-in required' },
  forbidden: { status: 403, summary: 'Forbidden' },
  insufficient_scope: { status: 403, summary: 'Insufficient scope' },
  account_disabled: { status: 403, summary: 'Account disabled' },
  /** The anti-automation challenge of a form (Turnstile) was missing or did not verify. */
  challenge_failed: { status: 403, summary: 'Challenge not passed' },
  /** An operator route that wants a recent passkey confirmation of this session. */
  passkey_step_up_required: { status: 403, summary: 'Passkey confirmation required' },
  signup_disabled: { status: 403, summary: 'Sign-up not available by this method' },
  /** The account signs in with a second step, and this door has no page to ask for it on. */
  second_factor_required: { status: 403, summary: 'Second step required' },
  not_found: { status: 404, summary: 'Not found' },
  method_not_allowed: { status: 405, summary: 'Method not allowed' },
  conflict: { status: 409, summary: 'Conflict' },
  gone: { status: 410, summary: 'Gone' },
  payload_too_large: { status: 413, summary: 'Payload too large' },
  unsupported_media_type: { status: 415, summary: 'Unsupported media type' },
  unprocessable: { status: 422, summary: 'Unprocessable' },
  rate_limited: { status: 429, summary: 'Too many requests' },
  /** Sign-up is held back for now, whatever the limit behind it. */
  signup_limited: { status: 429, summary: 'Sign-up is limited right now' },
  internal: { status: 500, summary: 'Internal error' },
  bad_gateway: { status: 502, summary: 'Bad gateway' },
  /** The anti-automation challenge could not be verified just now. */
  challenge_unavailable: { status: 503, summary: 'Challenge unavailable' },
  unavailable: { status: 503, summary: 'Unavailable' },
  timeout: { status: 504, summary: 'Timed out' },
} as const satisfies Record<string, { status: number; summary: string }>;

export type ProblemCode = keyof typeof PROBLEM_CODES;

export const PROBLEM_CODE_NAMES = Object.keys(PROBLEM_CODES) as ProblemCode[];

export function isProblemCode(value: unknown): value is ProblemCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PROBLEM_CODES, value);
}

/** The code a status gets when the refusal names none: the first entry with that status. */
const BY_STATUS = new Map<number, ProblemCode>();
for (const code of PROBLEM_CODE_NAMES) {
  const { status } = PROBLEM_CODES[code];
  // 400 and 401 have several entries; their generic one is named here.
  if (!BY_STATUS.has(status)) BY_STATUS.set(status, code);
}
BY_STATUS.set(400, 'invalid_request');
BY_STATUS.set(401, 'unauthenticated');
BY_STATUS.set(403, 'forbidden');
BY_STATUS.set(429, 'rate_limited');
BY_STATUS.set(503, 'unavailable');

/**
 * The code of a status. `http_<status>` is the last resort, for a 4xx status
 * this catalogue has no entry for; nothing in src/ may produce it
 * (all-exceptions.filter.spec.ts).
 */
export function problemCodeForStatus(status: number): ProblemCode | `http_${number}` {
  return BY_STATUS.get(status) ?? (status >= 500 ? 'internal' : `http_${status}`);
}

/**
 * `error` codes this server's handlers already put in a body, and the
 * catalogue code each one is. A body's `error` that is not listed says
 * nothing about the code (Nest's own `Bad Request`, `Unauthorized`).
 */
export const LEGACY_ERROR_CODES: Readonly<Record<string, ProblemCode>> = {
  password_breached: 'password_breached',
  email_not_verified: 'email_unverified',
  signup_disabled: 'signup_disabled',
  subnet_rate_limited: 'rate_limited',
  signup_rate_limited: 'signup_limited',
  signup_unavailable: 'unavailable',
  try_later: 'signup_limited',
  rate_limited: 'rate_limited',
  insufficient_scope: 'insufficient_scope',
  insufficient_user_authentication: 'insufficient_user_authentication',
  validation_failed: 'validation_failed',
  challenge_failed: 'challenge_failed',
  challenge_unavailable: 'challenge_unavailable',
  passkey_step_up_required: 'passkey_step_up_required',
  second_factor_required: 'second_factor_required',
  ip_flood: 'rate_limited',
  signin_rate_limited: 'rate_limited',
  email_change_limit: 'rate_limited',
  access_denied: 'forbidden',
  invalid_request: 'invalid_request',
};
