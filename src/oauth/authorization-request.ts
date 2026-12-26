import { BadRequestException } from '@nestjs/common';
import type { OAuthClient } from '@prisma/client';
import type { ResolvedAuthorizeParams } from './dto/oauth-requests';
import type { OAuthClientRegistryService } from './oauth-client-registry.service';
import type { OAuthService } from './oauth.service';
import type { LaneOrg } from './customer-lane';
import { assertResourceAllowed, assertResourceNamed } from './resource-registry';
import { assertS256Method } from './pkce-method';
import { suspendedAtAuthorize } from './client-suspension';
import { rawHasWalletGrant, withWalletAcr, withWalletScopeGrant } from './wallet-grant';
import { maxAgeSeconds } from './max-age';

export interface AuthorizationRequestDeps {
  clientRegistry: Pick<OAuthClientRegistryService, 'validateClient' | 'validateRedirectUri' | 'validateGrantType'>;
  oauthService: Pick<OAuthService, 'customerLaneOrg' | 'normalizeScope'>;
}

export interface CheckedAuthorizationRequest {
  client: OAuthClient;
  grantedScope: string;
  laneOrg: LaneOrg | null;
}

/**
 * Everything a request for a code must pass before anyone is asked anything:
 * the client, its redirect URI, the grant, the resource, the customer lane,
 * the scope, PKCE, and the wallet rule. One function for GET /authorize and
 * for the consent endpoints, so a flow that enters on the sign-in pages is
 * held to the same rules as one that enters on the API. Order is the error
 * precedence /authorize always had.
 *
 * `p.authorizationDetails` and `p.acrValues` are rewritten in place:
 * `wallet:pay` stands for the default wallet grant, and a wallet grant asks
 * for a passkey.
 */
export async function checkAuthorizationRequest(
  deps: AuthorizationRequestDeps,
  p: ResolvedAuthorizeParams,
): Promise<CheckedAuthorizationRequest> {
  // RFC 6749 §4.1.2.1: a suspended client is `unauthorized_client` here.
  const client = await deps.clientRegistry.validateClient(p.clientId).catch((e: unknown) => {
    throw suspendedAtAuthorize(e);
  });
  if (!deps.clientRegistry.validateRedirectUri(client, p.redirectUri)) {
    throw new BadRequestException('Invalid redirect_uri');
  }
  deps.clientRegistry.validateGrantType(client, 'authorization_code');
  // RFC 8707: refuse a resource this client may not bind to before the
  // person signs in, not after (resource-registry.ts; the token endpoint
  // checks again in resolveCodeAudience).
  assertResourceNamed(client, p.resource);
  assertResourceAllowed(client, p.resource);
  // Customer lane (customer-lane.ts): a bad org hint is refused here, before
  // the person signs in, like a bad resource.
  const laneOrg = await deps.oauthService.customerLaneOrg(client, p);
  const grantedScope = deps.oauthService.normalizeScope(p.scope || '', client);
  if (!p.codeChallenge) {
    throw new BadRequestException('code_challenge is required (PKCE)');
  }
  // We advertise S256-only in the OIDC discovery document, so reject the
  // weaker `plain` method instead of silently accepting it.
  if (p.codeChallengeMethod) assertS256Method(p.codeChallengeMethod);
  // OIDC Core §3.1.2.1: max_age is a non-negative number of seconds.
  maxAgeSeconds(p.maxAge);

  // `wallet:pay` is the wallet grant with its default limits.
  p.authorizationDetails = withWalletScopeGrant(grantedScope, p.authorizationDetails);
  // A request for the person's wallet is approved with a passkey: ask for
  // it before the consent screen, through the ordinary step-up.
  if (rawHasWalletGrant(p.authorizationDetails)) p.acrValues = withWalletAcr(p.acrValues);
  return { client, grantedScope, laneOrg };
}
