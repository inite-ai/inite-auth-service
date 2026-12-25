import { Controller, Get, Query, BadRequestException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { Access } from '../access/access.decorator';

@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthClientInfoController {
  constructor(private readonly clientRegistry: OAuthClientRegistryService) {}

  /**
   * Get public client info (for consent page)
   *
   * Throttled to prevent enumeration of registered clientIds by anyone
   * who can reach the endpoint. Legitimate consent page loads it once
   * per session.
   */
  @Access.public('what the consent screen shows about a client')
  @Get('client-info')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async clientInfo(@Query('client_id') clientId: string) {
    if (!clientId) throw new BadRequestException('client_id is required');
    return await this.clientRegistry.getClientInfo(clientId);
  }
}
