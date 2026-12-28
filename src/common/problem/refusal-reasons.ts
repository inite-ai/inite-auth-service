import { PROBLEM_CODE_NAMES, type ProblemCode } from './problem-codes';

/**
 * Why a request was refused, as this server knows it. Finer than the problem
 * code the caller reads (problem-codes.ts): `bad_credentials` outside is
 * `unknown_account`, `no_password`, `account_disabled`, `account_locked` or
 * `bad_credentials` here. A reason is never put in a response; it is the
 * `reason` of the security event (security-events/catalogue.ts) and a metric
 * label, so the set is closed.
 */
const INTERNAL_REASONS = [
  // Sign-in
  'unknown_account',
  'no_password',
  'account_locked',
  'second_factor_failed',
  'code_invalid',
  'code_expired',
  'code_burned',
  // A mailed verification code (identity/email-code-limits.service.ts)
  'wrong_code',
  'unknown_code',
  'nothing_pending',
  'token_invalid',
  'token_expired',
  // A mailed link presented outside the session of the account it is for.
  'session_required',
  'challenge_expired',
  'unknown_credential',
  'counter_regressed',
  'last_sign_in_method',
  'demo_account',
  'provider_refused',
  'state_mismatch',
  // SAML: an assertion presented twice; an account the assertion names only by its address.
  'assertion_replayed',
  'identity_not_linked',
  // Sign-up and mail
  'disposable_domain',
  'mail_domain_unreachable',
  'address_taken',
  'signup_global_limit',
  'subnet_limit',
  'verified_domain_limit',
  'verified_mx_limit',
  'mail_budget',
  'mail_recipient_limit',
  'mail_suppressed',
  'resend_cooldown',
  'door_pressure',
  'store_unavailable',
  // Tokens (RFC 6749 and its extensions)
  'invalid_client',
  'client_suspended',
  'invalid_grant',
  'invalid_scope',
  'invalid_target',
  'unsupported_grant_type',
  'unauthorized_client',
  'refresh_reuse',
  // A grant the token endpoint refused (security-events/token-refusal.ts)
  'code_replay',
  'pkce_mismatch',
  'redirect_mismatch',
  'client_mismatch',
  'refresh_rotated',
  'dpop_invalid',
  'dpop_binding',
  'authorization_pending',
  'slow_down',
  'access_denied',
  // An account created without an e-mail address, held until it adds one (auth/email-required.ts).
  'email_missing',
  'expired_token',
  'token_exchange_refused',
  // A client_id URL whose metadata document was not accepted (oauth/client-metadata-document.ts)
  'host_not_allowed',
  'host_denied',
  'documents_disabled',
  'document_unreachable',
  'document_unavailable',
  'document_invalid',
  'name_reserved',
  'auth_method_downgrade',
  'daily_cap',
  'other',
] as const;

export type RefusalReason = ProblemCode | (typeof INTERNAL_REASONS)[number];

export const REFUSAL_REASONS: readonly RefusalReason[] = [...PROBLEM_CODE_NAMES, ...INTERNAL_REASONS];

const KNOWN = new Set<string>(REFUSAL_REASONS);

export function isRefusalReason(value: unknown): value is RefusalReason {
  return typeof value === 'string' && KNOWN.has(value);
}
