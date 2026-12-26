import { Body, Controller, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Access } from '../access/access.decorator';
import { CurrentUserId } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { establishSession } from '../auth/session/establish-session';
import { sessionAuthn } from '../auth/session/session-authn';
import { sessionSecret } from '../common/session-secret';
import { emitSecurityEvent } from '../security-events/emit';
import { TwoFactorCodeDto } from './dto/two-factor-code.dto';
import { SecondFactorService } from './second-factor.service';

/**
 * A second-factor confirmation inside a session: a person who is signed in
 * presents a code of their own authenticator app (or a backup code), and
 * the browser session of that same account is raised: its `amr` gains what
 * was proven and `mfa`, and it is regenerated, as a passkey step-up does
 * (auth/passkey-step-up.controller.ts). The code is checked by the same
 * rules as at sign-in: taken once, counted per account.
 *
 * A caller that holds only a bearer token has no session here to raise.
 * It is told the code was right and that nothing was raised, and no
 * step-up is recorded.
 */
@ApiTags('identity')
@Access.person()
@Controller({ path: 'auth/identity/2fa', version: '1' })
export class TwoFactorStepUpController {
  private readonly sessionSecret: string;

  constructor(
    private readonly secondFactor: SecondFactorService,
    config: ConfigService,
  ) {
    this.sessionSecret = sessionSecret(config);
  }

  // eslint-disable-next-line max-params -- NestJS route handler (parameters are @CurrentUserId/@Body/@Req/@Res)
  @Post('verify')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Confirm a second-factor code; raises the session of the same account' })
  async verify(
    @CurrentUserId() userId: string,
    @Body() body: TwoFactorCodeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const method = await this.secondFactor.verify(userId, body.code);
    // Only the session of the account that proved the factor is raised.
    if (req.session?.userId !== userId) return { verified: true, raised: false };

    const before = sessionAuthn(req.session);
    const amr = [...new Set([...before.amr, method, 'mfa'])];
    await establishSession(req, res, {
      sessionSecret: this.sessionSecret,
      userId,
      amr,
      passkeyAt: before.passkeyAt,
    });
    emitSecurityEvent({
      event: 'step_up.succeeded',
      kind: 'totp',
      subjectUserId: userId,
      actor: { kind: 'person', userId },
      details: { amr, secondFactor: method },
    });
    return { verified: true, raised: true, amr };
  }
}
