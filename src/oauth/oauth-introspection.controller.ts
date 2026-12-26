import { Controller, Post, Body, Req, UseGuards, BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ClientIdThrottlerGuard } from './client-throttler.guard';
import { type ClientAuthBody, ClientAuthService } from './client-auth.service';
import { TokenIntrospectionService } from './token-introspection.service';
import { Access } from '../access/access.decorator';

@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthIntrospectionController {
  constructor(
    private readonly clientAuth: ClientAuthService,
    private readonly introspection: TokenIntrospectionService,
  ) {}

  /**
   * Token introspection endpoint (RFC 7662). The answer is decided by
   * TokenIntrospectionService; this route authenticates the caller.
   *
   * Per-client throttle for the same reason as /revoke. 60/min — more
   * generous because RSes legitimately introspect on every request and
   * cache only briefly.
   */
  @Access.clientAuth('RFC 7662: the client authenticates in the request')
  @Post('introspect')
  @UseGuards(ClientIdThrottlerGuard)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async introspect(@Body('token') token: string, @Body() body: ClientAuthBody, @Req() req?: Request) {
    if (!token) throw new BadRequestException('token is required');

    // By the method it is registered for: a secret, a client assertion, a client certificate.
    const caller = await this.clientAuth.authenticateCaller({
      body,
      audiences: this.clientAuth.introspectionAudiences(),
      req,
    });
    return this.introspection.introspect(token, caller);
  }
}
