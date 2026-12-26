import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Access } from '../../access/access.decorator';
import { LoggerService } from '../../common/logger.service';
import { swallow } from '../../common/fire-and-forget';
import { markRefusalDescribed } from '../../security-events/http-refusal';
import { AuthService } from '../auth.service';
import { SecondStepDto } from './dto/second-step.dto';
import { SecondStepService } from './second-step.service';

/**
 * The second step of a sign-in.
 *
 *   GET  /v1/auth/second-step → { pending, expires_in? }: whether this
 *        browser has a first factor waiting for its code.
 *   POST /v1/auth/second-step { code } → the answer the first-factor door
 *        would have given (token, profile), and where the sign-in goes on.
 *
 * Nobody is signed in when these are called. The proof is the pending step
 * in this browser's session, left there by a first factor that succeeded,
 * together with a code of the account's authenticator app or one of its
 * backup codes.
 */
@ApiTags('auth')
@Controller({ path: 'auth/second-step', version: '1' })
export class SecondStepController {
  private readonly logger = new LoggerService();

  constructor(
    private readonly secondStep: SecondStepService,
    private readonly auth: AuthService,
  ) {
    this.logger.setContext('SecondStepController');
  }

  @Access.public("says only whether this browser's own sign-in is waiting for a code")
  @Get()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiOperation({ summary: 'Whether this browser has a sign-in waiting for its second step' })
  status(@Req() req: Request) {
    return this.secondStep.status(req);
  }

  @Access.public(
    'sign-in: the pending first factor of this browser and a second-factor code are the proof',
  )
  @Post()
  @HttpCode(200)
  // Per address here; per account, wherever it is tried from, in SecondFactorService.
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Complete a sign-in with an authenticator or backup code' })
  async complete(
    @Body() body: SecondStepDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    let done;
    try {
      done = await this.secondStep.complete(req, res, body.code);
    } catch (error) {
      // The service wrote the refusal with its door and reason.
      markRefusalDescribed(req);
      throw error;
    }
    this.auth
      .notifyNewDeviceIfNeeded(done.user.id, {
        userAgent: req.get('user-agent') || req.headers['user-agent'],
        ip: req.ip || req.socket?.remoteAddress,
      })
      .catch(swallow(this.logger, 'new-device notification'));
    return done;
  }
}
