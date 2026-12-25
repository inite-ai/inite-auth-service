/**
 * The principal attached to `req.user` by JwtStrategy.validate().
 *
 * A discriminated union on `kind`:
 *  - `user`    — a person (access token with a userId). Carries identity +
 *                profile metadata.
 *  - `machine` — a service (client_credentials M2M token, no userId). Carries
 *                the calling client + tenant, authorized off `scope`.
 *
 * Keep this in sync with JwtStrategy.validate() — it is the single source of
 * truth for what routes can rely on after JwtAuthGuard.
 */
export interface UserPrincipal {
  kind: 'user';
  userId: string;
  did: string;
  email: string | null;
  metadata: Record<string, unknown> | null;
  scope: Set<string>;
  /** The client the access token was issued to (RFC 9068 client_id), when it says. */
  clientId?: string | null;
  /** The passkey ceremony the token states (`amr` ∋ fido + `auth_time`), if any. */
  passkeyAt?: Date | null;
  /**
   * What the token was made for (token-use.ts): Auth's own first-party token,
   * or an OAuth access token issued to a client. Bearer guards admit an
   * access token only at the routes that say so.
   */
  tokenUse: 'session' | 'access';
  /** Access token only: its audience includes this issuer and its client is first-party. */
  authResource?: boolean;
  /**
   * The party the token says is acting for this person (RFC 8693 `act`): an
   * agent of a third-party client. Read by access/principal.ts only; the
   * guards' decisions do not depend on it.
   */
  actor?: { sub: string | null; clientId: string | null } | null;
}

export interface MachinePrincipal {
  kind: 'machine';
  sub: string;
  clientId: string | null;
  audience: string | string[] | null;
  companyId: string | null;
  scope: Set<string>;
  /** The token's client registered itself (RFC 7591, a `dcr_` client id). */
  dynamicClient?: boolean;
  /** The token came out of an RFC 8693 exchange: it carries `act`. */
  delegated?: boolean;
  /** Set by AdminGuard once the client row proved a marked machine operator. */
  operatorClient?: { companyId: string | null } | null;
}

export type AuthenticatedUser = UserPrincipal | MachinePrincipal;
