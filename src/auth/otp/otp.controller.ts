import {
  Controller,
  Post,
  Body,
  Req,
  Res,
  UseGuards,
  HttpCode,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { OtpService } from './otp.service';
import { establishSession } from '../session/establish-session';
import { stampSession } from '../session/session-cutoff';
import { AuthService } from '../auth.service';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { LoginEmailThrottlerGuard } from '../guards/login-throttler.guard';
import { IpFloodGuard } from '../guards/ip-flood.guard';
import { LoggerService } from '../../common/logger.service';
import { RequestOtpLoginDto } from './dto/request-otp-login.dto';
import { VerifyOtpLoginDto } from './dto/verify-otp-login.dto';
import { RequestMfaOtpDto } from './dto/request-mfa-otp.dto';
import { VerifyMfaOtpDto } from './dto/verify-mfa-otp.dto';
import { CurrentUserId } from '../decorators/current-user.decorator';
import { Access } from '../../access/access.decorator';
import { ChallengeGuard, RequiresChallenge } from '../../common/challenge/challenge.guard';
import { SignInDoor } from '../../common/throttle/sign-in-door.decorator';

/**
 * Email/SMS one-time-passcode endpoints.
 *
 *   POST /v1/auth/otp/request      → email a login code (always generic)
 *   POST /v1/auth/otp/verify       → verify + establish session (login factor)
 *   POST /v1/auth/otp/mfa/request  → step-up code for the current user
 *   POST /v1/auth/otp/mfa/verify   → verify step-up, raises session amr
 */
@ApiTags('auth')
@Access.person()
@Controller({ path: 'auth/otp', version: '1' })
export class OtpController {
  private readonly logger = new LoggerService();
  private readonly sessionSecret: string;

  constructor(
    private readonly otp: OtpService,
    private readonly authService: AuthService,
    private readonly config: ConfigService,
  ) {
    this.logger.setContext('OtpController');
    this.sessionSecret =
      this.config.get<string>('SESSION_SECRET') ||
      this.config.get<string>('JWT_SECRET') ||
      '';
  }

  @Access.public('sign-in start: mails a one-time code')
  @Post('request')
  @HttpCode(200)
  // Per address (LoginEmailThrottlerGuard + OtpService's cooldown and hourly
  // cap), per IP (the global throttler) and per IP across addresses (IpFloodGuard).
  @RequiresChallenge('signup', 'email_code')
  @UseGuards(LoginEmailThrottlerGuard, IpFloodGuard, ChallengeGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Email a one-time login code' })
  async requestLogin(@Body() body: RequestOtpLoginDto) {
    await this.otp.requestEmailLoginCode(body.email);
    // Always-generic response: never reveal whether the email exists.
    return { sent: true };
  }

  @Access.public('sign-in: the mailed code is the proof')
  @Post('verify')
  @SignInDoor('otp')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Verify a login code and start a session' })
  async verifyLogin(
    @Body() body: VerifyOtpLoginDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { user, isNewUser } = await this.otp.verifyEmailLoginCode(
      body.email,
      body.code,
    );

    await this.establishSession(req, res, { userId: user.id, amr: ['otp'] });
    const accessToken = this.authService.generateTokenForUser(user);

    res.json({
      access_token: accessToken,
      user: {
        id: user.id,
        did: user.did,
        email: user.email,
        name: user.name,
      },
      is_new_user: isNewUser,
    });
  }

  @Post('mfa/request')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Send a step-up code to the current user' })
  async requestMfa(
    @Body() body: RequestMfaOtpDto,
    @CurrentUserId() userId: string,
  ) {
    await this.otp.requestMfaCode(userId, body.channel, body.phone);
    return { sent: true };
  }

  @Post('mfa/verify')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Verify a step-up code; raises the session amr' })
  async verifyMfa(
    @Body() body: VerifyMfaOtpDto,
    @CurrentUserId() userId: string,
    @Req() req: Request,
  ) {
    await this.otp.verifyMfaCode(userId, body.code);

    // Record the satisfied factor on the session so step-up enforcement can
    // see the raised assurance level (see RFC 9470 / acr handling).
    // Only the session of the account that proved the factor is raised.
    if (req.session && req.session.userId === userId) {
      const amr: string[] = Array.isArray(req.session.amr)
        ? req.session.amr
        : [];
      if (!amr.includes('otp')) amr.push('otp');
      req.session.amr = amr;
      // A fresh proof by the session's own account: the confirmation a
      // change to credentials asks for (recent-auth.guard.ts).
      stampSession(req.session);
      await new Promise<void>((resolve) =>
        req.session.save(() => resolve()),
      );
    }
    return { verified: true };
  }

  /** Regenerate the session, bind the user + amr, set the signed cookie. */
  private async establishSession(
    req: Request,
    res: Response,
    bind: { userId: string; amr: string[] },
  ): Promise<void> {
    return establishSession(req, res, {
      sessionSecret: this.sessionSecret,
      ...bind,
    });
  }
}
