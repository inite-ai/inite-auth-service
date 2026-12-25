import type { OAuthClient } from '@prisma/client';
import { CLIENT_TOKEN_USE } from '../auth/token-use';
import { sanitizeCustomClaims } from '../oauth/custom-claims';
import { agentDid, isSelfAgent } from '../oauth/self-agent';

/** What a client_credentials token is built from, after the grant's checks. */
export interface ClientTokenRequest {
  client: OAuthClient;
  /** The granted scopes (requested ∩ what the client may hold). */
  scopes: string[];
  /** The resolved audience: the one asked for, or the client's default. */
  audience: string;
  /** Lifetime in seconds: signed as `exp` and reported as `expires_in`. */
  ttl: number;
  /** RFC 9449 thumbprint of the DPoP key proven on the request. */
  dpopJkt?: string;
  /** RFC 8705 §3.1 certificate thumbprint (base64url SHA-256 of the DER). */
  certThumbprint?: string;
}

/** The claims of a client_credentials token (the registered ones are set at signing). */
export function clientTokenClaims(
  request: ClientTokenRequest,
  issuer: string,
): Record<string, unknown> {
  const { client, scopes: grantedScopes, dpopJkt, certThumbprint } = request;
  // An agent that registered itself with its own key is somebody: its
  // did:web, whose document publishes that key (self-agent.ts).
  const sub = isSelfAgent(client)
    ? agentDid(issuer, client.clientId)
    : (client.companyId ?? client.clientId);

  const claims: Record<string, unknown> = {
    sub,
    client_id: client.clientId,
    // The positive mark of a machine token (src/auth/token-use.ts).
    token_use: CLIENT_TOKEN_USE,
    scopes: grantedScopes,
    scope: grantedScopes.join(' '),
    // Per-client vertical claims (policy/packs) — allow-listed keys
    // only, so they cannot shadow the registered claims here.
    ...sanitizeCustomClaims(client.customClaims),
  };
  // Sender-constraint confirmation (RFC 7800 cnf). A client may present a
  // DPoP proof (RFC 9449 §6.1, jkt) and/or a client certificate (RFC 8705
  // §3.1, x5t#S256); resource servers verify whichever the token carries.
  const cnf: Record<string, string> = {};
  if (dpopJkt) cnf.jkt = dpopJkt;
  if (certThumbprint) cnf['x5t#S256'] = certThumbprint;
  if (Object.keys(cnf).length > 0) {
    claims.cnf = cnf;
  }
  return claims;
}
