import { Controller, Get, UseGuards, UnauthorizedException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { OAuthService } from './oauth.service';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AcceptsAnyAccessToken } from '../auth/token-use';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { Access } from '../access/access.decorator';

@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthUserinfoController {
  constructor(
    private readonly oauthService: OAuthService,
    private readonly clientRegistry: OAuthClientRegistryService,
  ) {}

  /**
   * User info endpoint (OIDC)
   */
  @Access.person({ audience: 'any' })
  @Get('userinfo')
  @AcceptsAnyAccessToken()
  @UseGuards(JwtAuthGuard)
  async userinfo(@CurrentUser() principal: AuthenticatedUser) {
    if (principal.kind !== 'user') throw new UnauthorizedException('user access token required');
    // A suspended client's access token reads nothing here (client-suspension.ts).
    if (await this.clientRegistry.isClientSuspended(principal.clientId)) throw new UnauthorizedException();
    // The grant (client and scope) decides first-party claims such as telegram_id.
    return await this.oauthService.getUserInfo(principal.userId, {
      clientId: principal.clientId,
      scope: principal.scope,
    });
  }
}
