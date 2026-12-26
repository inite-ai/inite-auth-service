import { HttpException } from '@nestjs/common';
import { problemCodeOf } from '../../common/problem/problem';
import { reasonOfRefusal } from '../../security-events/reasons';

/** Kept beside the error, never in it: nothing here can reach a response body. */
const carried = new WeakMap<object, Record<string, string>>();

/**
 * Remember the /authorize request in flight beside a failure that happened
 * after the flow's state was read. The state is taken once, in the browser
 * that started the flow, so by then only the error can still say which
 * request the person was in the middle of. Returns the error unchanged.
 */
export function carryOAuthParams<T>(error: T, oauthParams: Record<string, string>): T {
  if (typeof error === 'object' && error !== null) carried.set(error, oauthParams);
  return error;
}

/** The request a failed sign-in was for: empty when the state was never read. */
export function carriedOAuthParams(error: unknown): Record<string, string> {
  return (typeof error === 'object' && error !== null ? carried.get(error) : undefined) ?? {};
}

/** Refusals the login page has its own words for (frontend/components/SocialLogin.tsx). */
const PAGE_CODES: ReadonlySet<string> = new Set(['signup_disabled', 'signup_limited']);

/**
 * The code the login page is sent after a provider round-trip failed: the
 * refusal's own where the person can act on it, else the door's generic one.
 * Which account, and why it was refused, is never in it.
 */
export function pageCode(error: unknown, generic: string): string {
  if (!(error instanceof HttpException)) return generic;
  const code = problemCodeOf(error);
  return PAGE_CODES.has(code) ? code : generic;
}

/** The reason the security event records: the refusal's own, when it is one. */
export function eventReason(error: unknown, generic: string): string {
  return error instanceof HttpException ? reasonOfRefusal(error) : generic;
}
