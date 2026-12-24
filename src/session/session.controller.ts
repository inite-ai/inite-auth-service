import { AcceptsAuthResourceToken } from '../auth/token-use';
import {
  Controller,
  Get,
  Delete,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SessionService } from './session.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RecentAuthGuard } from '../auth/recent-auth.guard';
import { CurrentUserId } from '../auth/decorators/current-user.decorator';
import { Access } from '../access/access.decorator';

@ApiTags('auth')
@Access.person()
@Controller({ path: 'auth/session', version: '1' })
@UseGuards(JwtAuthGuard)
export class SessionController {
  constructor(private readonly sessionService: SessionService) {}

  @AcceptsAuthResourceToken()
  @Access.person({ audience: 'auth-resource' })
  @Get('active')
  async getActiveSessions(@CurrentUserId() userId: string) {
    return await this.sessionService.getActiveSessions(userId);
  }

  // Ending a session is Auth's own token's to do: a product's access token
  // reads the list above and changes nothing.
  @Delete(':sessionId')
  async revokeSession(
    @CurrentUserId() userId: string,
    @Param('sessionId') sessionId: string,
  ) {
    await this.sessionService.revokeSession(userId, sessionId);
    return { success: true };
  }

  /**
   * Revoke every session. `?except=<sessionId>` keeps one alive, which is
   * how the account page offers "sign out everywhere else" without logging
   * the user out of the tab they are securing the account from. Needs a
   * recent sign-in (recent-auth.guard.ts).
   */
  @Delete()
  @UseGuards(RecentAuthGuard)
  async revokeAllSessions(
    @CurrentUserId() userId: string,
    @Query('except') except?: string,
  ) {
    await this.sessionService.revokeAllSessions(userId, except);
    return { success: true };
  }
}





