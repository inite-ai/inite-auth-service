import { Global, Module } from '@nestjs/common';
import { RevocationFeedService } from './revocation-feed.service';

/**
 * Global so the account and admin modules write the feed where they end
 * access, without importing each other. The route that serves it is with the
 * other token routes (oauth/oauth-revocations.controller.ts).
 */
@Global()
@Module({
  providers: [RevocationFeedService],
  exports: [RevocationFeedService],
})
export class RevocationModule {}
