import { Global, Module } from '@nestjs/common';
import { DpopRequestService } from './dpop-request.service';
import { DpopService } from './dpop.service';

/**
 * DPoP (RFC 9449) proof validation. Global: the token endpoint (OAuthModule)
 * and the access-token verifier of this server's own endpoints (AuthModule)
 * both use it.
 */
@Global()
@Module({
  providers: [DpopService, DpopRequestService],
  exports: [DpopService, DpopRequestService],
})
export class DpopModule {}
