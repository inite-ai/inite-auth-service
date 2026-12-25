import type { OAuthClient } from '@prisma/client';
import { MCP_AUTHORIZATION_DETAILS_TYPE } from '../oauth/authorization-details.config';
import { sanitizeCustomClaims } from '../oauth/custom-claims';
import { EXCHANGE_TOKEN_USE } from '../oauth/exchange-subject';

/** What an RFC 8693 exchanged token is built from, after the grant's checks. */
export interface DelegatedTokenRequest {
  /** The exchanging client. */
  client: OAuthClient;
  /** The verified claims of the subject token, as the operator rule left them. */
  subject: Record<string, unknown>;
  /** The verified claims of the actor token, when one was presented. */
  actor?: Record<string, unknown>;
  /** The granted scopes (requested ∩ subject ∩ what the client may hold). */
  scopes: string[];
  audience: string;
  /** Lifetime in seconds, never longer than what is left of the subject. */
  ttl: number;
}

/**
 * Identity context carried over from the subject token so the target
 * resource keeps tenant + role attribution across the exchange (e.g.
 * brain maps org→companyId and sub→userId for per-user memory).
 * Authorization-bearing claims are NOT copied — the issued scope was
 * already narrowed by the grant.
 */
function subjectIdentityClaims(subject: Record<string, unknown>): Record<string, unknown> {
  const carried: Record<string, unknown> = {};
  // org_role says which org the role is held in, and `demo` that the org is
  // the read-only demo tenant: without them the target had `roles` alone
  // to go by, an array that names no org (issued-roles.ts).
  for (const key of ['org', 'org_id', 'org_role', 'org_slug', 'demo', 'roles']) {
    if (subject[key] !== undefined) carried[key] = subject[key];
  }
  // The one value the issuer ever writes: a resource server tells an INITE
  // operator from a tenant admin by it, across the exchange as well. The
  // subject token is ours and verified, so the claim is ours too.
  if (subject.platform_role === 'superadmin') {
    carried.platform_role = 'superadmin';
    // How and when the operator authenticated, when the subject says so.
    for (const key of ['amr', 'auth_time']) {
      if (subject[key] !== undefined) carried[key] = subject[key];
    }
  }
  return carried;
}

/**
 * RFC 9396 details carried across the exchange. Only the MCP grant
 * type rides along — those entries are user-consented per-tool
 * permissions the exchanged token's resource enforces. Other types
 * (e.g. payment_initiation) stay bound to the original audience.
 */
function subjectMcpAuthorizationDetails(subject: Record<string, unknown>): unknown[] {
  const raw = subject.authorization_details;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (d): d is Record<string, unknown> =>
      typeof d === 'object' &&
      d !== null &&
      (d as { type?: unknown }).type === MCP_AUTHORIZATION_DETAILS_TYPE,
  );
}

/** The claims of an exchanged token (the registered ones are set at signing). */
export function delegatedTokenClaims(request: DelegatedTokenRequest): Record<string, unknown> {
  const { client, subject, actor, scopes: grantedScopes } = request;
  // Actor: the party acting on behalf of the subject. Defaults to the
  // calling client; a presented actor_token nests its sub (RFC 8693 §4.1).
  let act: Record<string, unknown> = { sub: client.clientId };
  if (actor) {
    act = { sub: actor.sub, client_id: client.clientId };
  }
  const mcpDetails = subjectMcpAuthorizationDetails(subject);
  return {
    sub: subject.sub,
    client_id: client.clientId,
    act,
    token_use: EXCHANGE_TOKEN_USE,
    scopes: grantedScopes,
    scope: grantedScopes.join(' '),
    ...subjectIdentityClaims(subject),
    // The exchanging client's own vertical claims (policy/packs) —
    // a tenant can pin ABAC policy to the BFF/agent client itself.
    ...sanitizeCustomClaims(client.customClaims),
    // RFC 9396: per-tool MCP grants the user consented to ride the
    // exchange — the target resource gates its MCP tools by them.
    ...(mcpDetails.length > 0 ? { authorization_details: mcpDetails } : {}),
  };
}
