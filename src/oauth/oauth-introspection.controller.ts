import { Controller, Post, Body, UseGuards, BadRequestException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ClientIdThrottlerGuard } from './client-throttler.guard';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { AuthService } from '../auth/auth.service';
import { ApiKeysService } from './api-keys.service';
import { introspectedRoleClaims } from './org-claims';
import { Access } from '../access/access.decorator';

@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthIntrospectionController {
  constructor(
    private readonly clientRegistry: OAuthClientRegistryService,
    private readonly authService: AuthService,
    private readonly apiKeys: ApiKeysService,
  ) {}

  /**
   * Token introspection endpoint (RFC 7662)
   *
   * Per-client throttle for the same reason as /revoke. 60/min — more
   * generous because RSes legitimately introspect on every request and
   * cache only briefly.
   */
  @Access.clientAuth('RFC 7662: the client authenticates in the request')
  @Post('introspect')
  @UseGuards(ClientIdThrottlerGuard)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async introspect(
    @Body('token') token: string,
    @Body('client_id') clientId: string,
    @Body('client_secret') clientSecret: string,
  ) {
    if (!token) throw new BadRequestException('token is required');

    await this.clientRegistry.validateClientWithSecret(clientId, clientSecret);

    try {
      const payload = await this.authService.verifyToken(token);
      if (await this.clientRegistry.isClientSuspended(payload.client_id)) return { active: false };
      return {
        active: true,
        sub: payload.sub,
        client_id: payload.aud,
        scope: payload.scope || '',
        exp: payload.exp,
        iat: payload.iat,
        iss: payload.iss,
        // Tenant/role context so an introspecting RS resolves the same
        // principal as a local JWT verify (org→tenant, sub→user).
        ...(payload.org ? { org: payload.org, org_id: payload.org_id } : {}),
        ...introspectedRoleClaims(payload),
        // RFC 9449 §6.2 / RFC 8705 §3.2: surface the confirmation so an
        // introspecting RS can verify the sender constraint. `DPoP` only
        // for a key-bound token; a certificate-bound one stays `Bearer`.
        ...(payload.cnf ? { cnf: payload.cnf } : {}),
        token_type: (payload.cnf as { jkt?: unknown } | undefined)?.jkt ? 'DPoP' : 'Bearer',
      };
    } catch {
      // Not one of our JWTs — maybe a long-lived opaque API key.
      const apiKeyClaims = await this.apiKeys.introspectionClaims(token);
      return apiKeyClaims ? { active: true, ...apiKeyClaims } : { active: false };
    }
  }
}
