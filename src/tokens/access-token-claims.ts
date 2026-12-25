import type { GenerateTokensInput } from '../oauth/oauth-token-issuer.service';
import { orgClaims, type OrgContext } from '../oauth/org-claims';
import { platformRoleClaim } from '../oauth/platform-role-claim';
import type { SigningContext } from '../oauth/signing-context';

/** The claims of a user access token (the registered ones are set at signing). */
export function accessTokenClaims(
  input: GenerateTokensInput,
  sctx: SigningContext,
  orgCtx: OrgContext,
): Record<string, unknown> {
  const { user, clientId, scope } = input;
  return {
    sub: user.did,
    // RFC 9068 §2.2 — the client the token was issued to. Resource
    // servers use it for agent attribution when no act claim exists
    // (device-flow MCP clients call them directly, no exchange).
    client_id: clientId,
    userId: user.id,
    email: user.email,
    email_verified: user.emailVerified,
    name: user.name,
    picture: user.avatarUrl,
    roles: orgCtx.roles,
    ...platformRoleClaim(user),
    // With it under the passkey rule: how and when, for resource servers.
    ...sctx.operatorProof,
    ...orgClaims(orgCtx),
    // Per-client vertical claims (policy/packs) — allow-listed keys
    // only, so they can never shadow the registered claims above.
    ...(orgCtx.customClaims ?? {}),
    // RFC 8693 §4.1: the agent acting for the person, when it is one.
    ...(orgCtx.act ? { act: orgCtx.act } : {}),
    // RFC 9396: echo the granted authorization_details into the access token.
    ...(input.authorizationDetails?.length
      ? { authorization_details: input.authorizationDetails }
      : {}),
    // RFC 9449 §6.1: the key a resource server asks a proof from.
    ...(input.dpopJkt ? { cnf: { jkt: input.dpopJkt } } : {}),
    scope,
  };
}
