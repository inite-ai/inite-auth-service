import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUserId } from '../auth/decorators/current-user.decorator';
import { Access } from '../access/access.decorator';
import { ChallengeGuard, RequiresChallenge } from '../common/challenge/challenge.guard';
import { EmailAttachService } from './email-attach.service';
import { AttachEmailDto } from './dto/attach-email.dto';

/** The answer to every request for a link, whatever became of it. */
export const ATTACH_ANSWER = {
  success: true,
  message: 'If this address can be used, a verification link is on its way to it.',
} as const;

/**
 * The step an account without an e-mail address passes before it is issued
 * anything (email-required.ts): the hosted pages ask whether it applies, and
 * send the address the person types.
 *
 *   GET  /v1/auth/identity/email/attach → { required, pending_email }
 *   POST /v1/auth/identity/email/attach { email } → the same answer always
 */
@ApiTags('identity')
@Access.person()
@Controller({ path: 'auth/identity/email/attach', version: '1' })
export class EmailAttachController {
  constructor(private readonly attach: EmailAttachService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: 'Whether this account must add an e-mail address before it is issued tokens',
  })
  async status(@CurrentUserId() userId: string) {
    const status = await this.attach.status(userId);
    return { required: status.required, pending_email: status.pendingEmail };
  }

  @Post()
  @HttpCode(200)
  // It mails an address nobody has proven, like the sign-up doors.
  @RequiresChallenge('signup', 'email_attach')
  @UseGuards(JwtAuthGuard, ChallengeGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Mail a verification link to an address for an account that has none' })
  async request(@CurrentUserId() userId: string, @Body() body: AttachEmailDto) {
    await this.attach.request(userId, body.email);
    return ATTACH_ANSWER;
  }
}
