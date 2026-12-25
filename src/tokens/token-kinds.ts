import type { PasskeyAuthn } from '../auth/operator-assurance';
import type { TokenSubject } from '../auth/first-party-token';
import type { GenerateTokensInput } from '../oauth/oauth-token-issuer.service';
import type { OrgContext } from '../oauth/org-claims';
import type { SigningContext } from '../oauth/signing-context';
import type { ClientTokenRequest } from './client-token-claims';
import type { DelegatedTokenRequest } from './delegated-token-claims';
import type { DemoTokenRequest } from './demo-token-claims';
import type { EventTokenRequest } from './event-token';
import type { IdTokenInput } from './id-token-claims';
import type { LogoutTokenRequest } from './logout-token-claims';

/**
 * The kinds of token this server signs. Each has one request type (what the
 * caller knows once its own checks have passed) and one method of
 * TokenMintService that turns the request into claims, a header and a
 * signature.
 *
 *  - `session`   the first-party token a sign-in hands Auth's own UI;
 *  - `access`    a person's access token (authorization_code, refresh_token,
 *                device_code);
 *  - `id`        the ID token of the same grants;
 *  - `client`    a client_credentials token;
 *  - `delegated` an RFC 8693 exchanged token (on behalf of a subject);
 *  - `demo`      the read-only token of a demo persona;
 *  - `logout`    an OIDC back-channel logout token;
 *  - `event`     a security event token (RFC 8417).
 *
 * Refresh tokens are not here: they are opaque random values, stored as an
 * HMAC (src/oauth/refresh-token-secret.ts), never a JWT.
 */
export type TokenKind =
  | 'session'
  | 'access'
  | 'id'
  | 'client'
  | 'delegated'
  | 'demo'
  | 'logout'
  | 'event';

/** A sign-in: the account, and the passkey ceremony behind the session, if any. */
export interface SessionTokenRequest {
  user: TokenSubject;
  authn?: PasskeyAuthn;
}

/** A user grant after the issuer resolved the operator rule, the scope and the organisation. */
export interface AccessTokenRequest {
  grant: GenerateTokensInput;
  signing: SigningContext;
  org: OrgContext;
}

/** The same grant, with the identity claims resolved for the ID token. */
export interface IdTokenRequest {
  grant: IdTokenInput;
  signing: SigningContext;
  org: OrgContext;
}

export type {
  ClientTokenRequest,
  DelegatedTokenRequest,
  DemoTokenRequest,
  EventTokenRequest,
  LogoutTokenRequest,
};

/** The request each kind is minted from. */
export interface TokenRequests {
  session: SessionTokenRequest;
  access: AccessTokenRequest;
  id: IdTokenRequest;
  client: ClientTokenRequest;
  delegated: DelegatedTokenRequest;
  demo: DemoTokenRequest;
  logout: LogoutTokenRequest;
  event: EventTokenRequest;
}
