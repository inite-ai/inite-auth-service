import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AppOrgsController } from './app-orgs.controller';
import { AppOrgsGuard } from './app-orgs.guard';
import { AppOrgsCore } from './app-orgs-core.service';
import { AppOrgsService } from './app-orgs.service';
import { AppOrgMembersService } from './app-org-members.service';
import { AppOrgInvitesService } from './app-org-invites.service';

/**
 * App orgs (issue #350): /v1/app-orgs. AuthModule provides the JWT strategy
 * the guard extends; PrismaService and the audit service are global.
 */
@Module({
  imports: [AuthModule],
  controllers: [AppOrgsController],
  providers: [
    AppOrgsCore,
    AppOrgsService,
    AppOrgMembersService,
    AppOrgInvitesService,
    AppOrgsGuard,
  ],
})
export class AppOrgsModule {}
