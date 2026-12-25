import { randomUUID } from 'node:crypto';

/** exp/iat short window for a logout token: two minutes. */
export const LOGOUT_TOKEN_TTL_S = 120;

/** What a back-channel logout token is built from. */
export interface LogoutTokenRequest {
  /** The relying party the token is delivered to. */
  audience: string;
  /** The person signed out (their DID). */
  sub: string;
  /** The IdP session that ended, when it is known. */
  sid?: string;
}

/**
 * The claims of an OIDC Back-Channel Logout token (the registered ones are
 * set at signing): `sub` and, when known, `sid`; the `events` claim is exactly
 * the canonical URI; a `jti` unique per token; never a `nonce`.
 */
export function logoutTokenClaims(request: LogoutTokenRequest): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    sub: request.sub,
    events: {
      'http://schemas.openid.net/event/backchannel-logout': {},
    },
    jti: randomUUID(),
  };
  if (request.sid) payload.sid = request.sid;
  return payload;
}
