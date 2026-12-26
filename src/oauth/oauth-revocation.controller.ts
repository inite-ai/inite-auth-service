import { Controller, Post, Body, UseGuards, BadRequestException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ClientIdThrottlerGuard } from './client-throttler.guard';
import { type ClientAuthBody, ClientAuthService } from './client-auth.service';
import { OAuthTokenIssuerService } from './oauth-token-issuer.service';
import { LoggerService } from '../common/logger.service';
import { Access } from '../access/access.decorator';

@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthRevocationController {
  private readonly logger = new LoggerService();

  constructor(
    private readonly clientAuth: ClientAuthService,
    private readonly tokenIssuer: OAuthTokenIssuerService,
  ) {
    this.logger.setContext('OAuthRevocationController');
  }

  /**
   * Token revocation endpoint
   *
   * Keyed per client_id so one misbehaving client can't starve revoke
   * for the rest. 30/min lets legitimate "user logged out, revoke all
   * their refresh tokens" cleanup run through; an attacker burning
   * credentials trying to guess valid tokens trips the limit fast.
   */
  @Access.clientAuth('RFC 7009: the client authenticates in the request')
  @Post('revoke')
  @UseGuards(ClientIdThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async revoke(@Body('token') token: string, @Body() body: ClientAuthBody) {
    if (!token) throw new BadRequestException('token is required');

    // By its secret, or with a client assertion when it is registered for private_key_jwt.
    const caller = await this.clientAuth.authenticateCaller(body, this.clientAuth.revocationAudiences());
    // The authenticated client, not the id in the body: only its own tokens are revoked.
    const clientId = caller.clientId;
    await this.tokenIssuer.revokeToken(token, clientId);

    this.logger.oauth('Token revoked', { clientId });
    return { success: true };
  }
}
