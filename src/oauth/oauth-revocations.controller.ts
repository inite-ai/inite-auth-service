import { Controller, Get, Header, Headers, Query, UnauthorizedException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Access } from '../access/access.decorator';
import { SettingsService } from '../common/settings/settings.service';
import { REVOCATION_FEED_REQUIRES_CLIENT } from '../common/settings/revocation-settings';
import { RevocationFeedService } from '../revocation/revocation-feed.service';
import type { RevocationPage } from '../revocation/revocation-feed';
import { OAuthClientRegistryService } from './oauth-client-registry.service';

/** RFC 7617: `Basic base64(id:secret)`, each part form-encoded (RFC 6749 §2.3.1). */
function basicCredentials(header: string | undefined): { id: string; secret: string } | null {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header ?? '');
  if (!match) return null;
  const text = Buffer.from(match[1]!, 'base64').toString('utf8');
  const colon = text.indexOf(':');
  if (colon < 1) return null;
  try {
    return {
      id: decodeURIComponent(text.slice(0, colon)),
      secret: decodeURIComponent(text.slice(colon + 1)),
    };
  } catch {
    return null;
  }
}

@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthRevocationsController {
  constructor(
    private readonly feed: RevocationFeedService,
    private readonly clientRegistry: OAuthClientRegistryService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * The revocation feed (revocation/revocation-feed.ts): what a resource
   * server polls to refuse the tokens of a disabled account, of ended
   * sessions and of a suspended client before they expire.
   *
   * Read like the JWKS unless REVOCATION_FEED_REQUIRES_CLIENT is on; a
   * reader that does send credentials has them checked either way. The
   * budget is per network and wide: every process of every product behind
   * one egress asks every few seconds.
   */
  @Access.public(
    'revocation feed: hashed entries, read like the JWKS; client credentials when the setting asks',
  )
  @Get('revocations')
  @Throttle({ default: { limit: 6000, ttl: 60000 } })
  @Header('Cache-Control', 'private, no-store')
  async revocations(
    @Query('since') since: string | undefined,
    @Headers('authorization') authorization: string | undefined,
  ): Promise<RevocationPage> {
    const credentials = basicCredentials(authorization);
    if (credentials) {
      const client = await this.clientRegistry.validateClientWithSecret(
        credentials.id,
        credentials.secret,
      );
      if (client.isPublic) throw new UnauthorizedException('A confidential client is required');
    } else if (this.settings.flag(REVOCATION_FEED_REQUIRES_CLIENT)) {
      throw new UnauthorizedException('Client credentials are required');
    }
    return this.feed.read(typeof since === 'string' ? since : undefined);
  }
}
