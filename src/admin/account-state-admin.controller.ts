import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '../auth/guards/admin.guard';
import { SuperadminGuard } from '../auth/guards/superadmin.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { AccountStateService } from '../account/account-state.service';
import { TwoFactorResetService } from '../account/two-factor-reset.service';
import { AccountStateDto } from './dto/account-state.dto';
import { Access } from '../access/access.decorator';

const actorOf = (user: AuthenticatedUser): string => (user.kind === 'user' ? user.did : user.sub);

/**
 * Disabling an account and giving it back. Platform operators only: the
 * state is refused on every sign-in method and token path, and the account
 * cannot lift it itself (src/account/account-state.ts).
 */
@ApiTags('admin')
@Access.operator('platform')
@Controller({ path: 'admin/users', version: '1' })
@UseGuards(AdminGuard, SuperadminGuard)
export class AccountStateAdminController {
  constructor(
    private readonly accountState: AccountStateService,
    private readonly twoFactor: TwoFactorResetService,
  ) {}

  /** Ends every session, refresh token and agent of the account at once. */
  @Post(':userId/disable')
  async disable(
    @Param('userId') userId: string,
    @Body() body: AccountStateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.accountState.disable(userId, { actor: actorOf(user), reason: body?.reason });
  }

  @Post(':userId/enable')
  async enable(
    @Param('userId') userId: string,
    @Body() body: AccountStateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.accountState.enable(userId, { actor: actorOf(user), reason: body?.reason });
  }

  /**
   * For a person who lost the authenticator and the backup codes: removes
   * two-factor from the account and ends its sessions. The person signs in
   * with their first factor and sets two-factor up again.
   */
  @Post(':userId/two-factor/reset')
  async resetTwoFactor(
    @Param('userId') userId: string,
    @Body() body: AccountStateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.twoFactor.reset(userId, { actor: actorOf(user), reason: body?.reason });
  }
}
