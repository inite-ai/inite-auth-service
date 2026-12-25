import { ConfigService } from '@nestjs/config';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { RedisService } from '../common/redis.service';
import { PrismaService } from '../prisma/prisma.service';
import { RevocationFeedService } from '../revocation/revocation-feed.service';
import { SetBuilderService } from '../ssf/set-builder.service';
import { SetPushService } from '../ssf/set-push.service';
import { SsfEmitterService } from '../ssf/ssf-emitter.service';
import { AccountStateService } from './account-state.service';

export interface StandaloneAccountState {
  accountState: AccountStateService;
  prisma: PrismaService;
  close(): Promise<void>;
}

/**
 * AccountStateService outside the application, for the operator CLI
 * (scripts/account.ts): the service the admin API calls, over the same
 * database, Redis, audit log, revocation feed and security-event transmitter,
 * read from the same environment the application starts with. No HTTP
 * server, no scheduled job and no seeder runs.
 *
 * What it leaves out is the sign-up quota, which only `proveEmail` reads.
 */
export async function standaloneAccountState(): Promise<StandaloneAccountState> {
  const config = new ConfigService();
  const prisma = new PrismaService();
  const redis = new RedisService(config);
  await redis.onModuleInit();
  const audit = new OAuthAuditService(prisma);
  const ssf = new SsfEmitterService(
    prisma,
    new SetBuilderService(config),
    new SetPushService(prisma),
  );
  const feed = new RevocationFeedService(redis, prisma);
  // The two are property-injected in the application (account-state.service.ts).
  const accountState = Object.assign(new AccountStateService(prisma, redis, audit), { ssf, feed });
  return {
    accountState,
    prisma,
    async close() {
      await redis.onModuleDestroy();
      await prisma.$disconnect();
    },
  };
}
