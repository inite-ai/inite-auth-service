import * as crypto from 'crypto';

/**
 * Binds a federation flow to the browser that started it. `state` alone
 * lives server-side and says only that some browser started a flow; the
 * cookie says it was this one, so a callback URL completed elsewhere and
 * opened here signs nobody in. `__Host-`: Secure, Path=/, no Domain.
 */
export const STATE_COOKIE = '__Host-inite.fed';

export function sameState(cookie: string | undefined, state: string | undefined): boolean {
  if (!cookie || !state || cookie.length !== state.length) return false;
  return crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(state));
}
