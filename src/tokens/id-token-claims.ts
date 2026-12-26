import type { GenerateTokensInput } from '../oauth/oauth-token-issuer.service';
import { orgClaims, type OrgContext } from '../oauth/org-claims';
import { platformRoleClaim } from '../oauth/platform-role-claim';
import type { SigningContext } from '../oauth/signing-context';

/** The id_token's input: identity claims resolved before signing (telegram-claim.ts). */
export type IdTokenInput = GenerateTokensInput & { identityClaims?: Record<string, string> };

/** The claims of an ID token (the registered ones are set at signing). */
export function idTokenClaims(
  input: IdTokenInput,
  sctx: SigningContext,
  orgCtx: OrgContext,
): Record<string, unknown> {
  const { user, nonce } = input;
  const authnContext = input.authnContext ?? {};
  // nonce goes ONLY into the id_token per OIDC core §2 — access_token
  // does not carry it because RPs validate nonces on the id_token side.
  const idTokenClaims: Record<string, unknown> = {
    sub: user.did,
    email: user.email,
    email_verified: user.emailVerified,
    name: user.name,
    picture: user.avatarUrl,
    roles: orgCtx.roles,
    ...platformRoleClaim(user),
    ...orgClaims(orgCtx),
    ...input.identityClaims,
  };
  if (nonce) idTokenClaims.nonce = nonce;
  // amr is RFC 8176 — list of methods that authenticated the user
  // for this session. acr is a coarser bucket the RP can compare
  // against acr_values_supported. Both ride the id_token only.
  if (authnContext.amr && authnContext.amr.length > 0) {
    idTokenClaims.amr = authnContext.amr;
  }
  if (authnContext.acr) idTokenClaims.acr = authnContext.acr;
  // OIDC Core §2: when the person authenticated, in seconds. The time of the
  // session behind the grant, carried across refresh; left out when unknown.
  // An operator's proof below states its passkey ceremony in the same claim.
  if (authnContext.authTime) {
    idTokenClaims.auth_time = Math.floor(authnContext.authTime.getTime() / 1000);
  }
  Object.assign(idTokenClaims, sctx.operatorProof);
  return idTokenClaims;
}
