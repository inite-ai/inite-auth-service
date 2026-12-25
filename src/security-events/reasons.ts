import { HttpException } from '@nestjs/common';
import { problemCodeForStatus } from '../common/problem/problem-codes';
import { refusalMark } from '../common/problem/refusal';
import { isRefusalReason, type RefusalReason } from '../common/problem/refusal-reasons';

/**
 * Codes that are written at an older call site, or that a protocol names
 * differently, and the reason of the closed set each one is.
 */
const ALIASES: Readonly<Record<string, RefusalReason>> = {
  // Sign-up and mail
  email_domain_refused: 'disposable_domain',
  signup_rate_limited: 'signup_global_limit',
  subnet_rate_limited: 'subnet_limit',
  signup_unavailable: 'store_unavailable',
  try_later: 'signup_limited',
  email_not_verified: 'email_unverified',
  email_change_limit: 'rate_limited',
  ip_flood: 'rate_limited',
  signin_rate_limited: 'door_pressure',
  // Codes and links
  expired_code: 'code_expired',
  // Sign-in providers
  saml_failed: 'provider_refused',
  provider_error: 'provider_refused',
  telegram_not_linked: 'unknown_account',
  // Tokens
  invalid_credentials: 'invalid_client',
  unsupported_grant: 'unsupported_grant_type',
  token_exchange: 'token_exchange_refused',
  demo: 'demo_account',
  resource_dpop: 'dpop_invalid',
  invalid_token: 'unauthenticated',
  invalid_dpop_proof: 'dpop_invalid',
  use_dpop_nonce: 'dpop_invalid',
  interaction_required: 'access_denied',
  login_required: 'unauthenticated',
  consent_required: 'access_denied',
};

/**
 * Any reason as one of the closed set. A code that is already in the set is
 * itself; a known older name is its alias; `http_<status>` is the reason of
 * that status; anything else is `other`.
 */
export function closedReason(raw: unknown): RefusalReason | null {
  if (typeof raw !== 'string' || !raw) return null;
  if (isRefusalReason(raw)) return raw;
  const alias = ALIASES[raw];
  if (alias) return alias;
  const status = /^http_(\d{3})$/.exec(raw)?.[1];
  const coded = status ? problemCodeForStatus(Number(status)) : null;
  return coded && isRefusalReason(coded) ? coded : 'other';
}

/**
 * The reason of a refusal, from what the server knows and never from the
 * status alone when something better is known: the internal reason its throw
 * site named (refusal.ts), else the `error` code of its body, else the
 * reason of its status. Never the message: messages are free text.
 */
export function reasonOfRefusal(exception: unknown): RefusalReason {
  const marked = refusalMark(exception);
  if (marked) return marked.reason;
  if (!(exception instanceof HttpException)) return 'internal';
  const body = exception.getResponse();
  const code = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : null;
  const known = typeof code === 'string' && /^[a-z][a-z0-9_]{1,47}$/.test(code) ? closedReason(code) : null;
  if (known && known !== 'other') return known;
  return closedReason(`http_${exception.getStatus()}`) ?? 'other';
}

/**
 * The same, at a door where a person presents a credential: there a bare 401
 * is a credential that did not match, not a missing sign-in.
 */
export function reasonAtCredentialDoor(exception: unknown): RefusalReason {
  const reason = reasonOfRefusal(exception);
  return reason === 'unauthenticated' ? 'bad_credentials' : reason;
}
