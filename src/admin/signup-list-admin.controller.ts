import { Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SuperadminGuard } from '../auth/guards/superadmin.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/authenticated-user';
import { Access } from '../access/access.decorator';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import {
  DisposableListService,
  type DisposableListStatus,
} from '../common/signup/disposable-list.service';

/**
 * The list of disposable e-mail domains the service fetches by itself: what
 * it holds, where from, when it last succeeded or failed, and a way to ask
 * the sources now. The list is the same for every tenant, so this is for
 * platform operators only, like the runtime settings.
 */
@ApiTags('admin')
@Access.operator('platform')
@Controller({ path: 'admin/signup/disposable-list', version: '1' })
@UseGuards(SuperadminGuard)
export class SignupListAdminController {
  constructor(
    private readonly list: DisposableListService,
    private readonly audit: OAuthAuditService,
  ) {}

  @Get()
  status(): Promise<DisposableListStatus> {
    return this.list.status();
  }

  /** Ask every source now. `refreshed` is false when another instance was already doing it. */
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DisposableListStatus & { refreshed: boolean }> {
    const refreshed = await this.list.refresh({ force: true });
    await this.audit.record({
      event: 'admin.signup.disposable_list.refresh',
      clientId: null,
      sub: actorOf(user),
      success: true,
      metadata: { refreshed },
    });
    return { ...(await this.list.status()), refreshed };
  }
}

function actorOf(user: AuthenticatedUser): string | null {
  const principal = user as { did?: string; userId?: string; sub?: string };
  return principal.did ?? principal.userId ?? principal.sub ?? null;
}
