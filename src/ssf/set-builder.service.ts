import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TokenMintService } from '../tokens/token-mint.service';

/**
 * Builds signed Security Event Tokens (SET, RFC 8417) for CAEP/RISC events.
 * Signed with the active RS256 signing key + kid, so receivers verify against
 * the same /.well-known/jwks.json as normal tokens. `typ: secevent+jwt`.
 * The claims, the header and the signature are TokenMintService's
 * (tokens/event-token.ts).
 */
@Injectable()
export class SetBuilderService {
  private readonly tokenMint: TokenMintService;

  constructor(
    config: ConfigService,
    // Optional: unit fixtures build this service without it, and it then
    // mints over the configuration it was given (TokenMintService.over).
    @Optional() tokenMint?: TokenMintService,
  ) {
    this.tokenMint = tokenMint ?? TokenMintService.over({ config });
  }

  async build(input: {
    eventType: string;
    subject: string;
    audience: string[];
    claims?: Record<string, unknown>;
  }): Promise<{ jwt: string; jti: string } | null> {
    return this.tokenMint.event(input);
  }
}
