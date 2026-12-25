import { principalOfRequest, requirePerson } from '../access/current-principal.decorator';
import {
  Controller,
  ForbiddenException,
  Post,
  Body,
  HttpCode,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import type { AuthenticationResponseJSON } from '@simplewebauthn/types';
import { AuthService } from './auth.service';
import { PasskeyService } from './passkey.service';
import { JwtOrSessionGuard } from './guards/jwt-or-session.guard';
import { LoggerService } from '../common/logger.service';
import { establishSession } from './session/establish-session';
import { PasskeyResponseDto } from './dto/passkey-response.dto';
import { PASSKEY_AMR } from './operator-assurance';
import { Access } from '../access/access.decorator';
import { refusal } from '../common/problem/refusal';

/**
 * Passkey step-up (issue #363): a person who is already signed in performs a
 * passkey ceremony with a passkey of their OWN account, which raises the
 * session (`amr` gains `fido`, the ceremony's time is recorded). It is what
 * an operator who signed in with a password does to become an operator when
 * OPERATOR_REQUIRES_PASSKEY is on; for anyone else it only strengthens the
 * session. It signs nobody in: a passkey of another account is refused.
 */
@ApiTags('auth')
@Access.session()
@Controller({ path: 'auth/passkey/step-up', version: '1' })
@UseGuards(JwtOrSessionGuard)
export class PasskeyStepUpController {
  private readonly logger = new LoggerService();
  private readonly sessionSecret: string;

  constructor(
    private readonly authService: AuthService,
    private readonly passkeyService: PasskeyService,
    config: ConfigService,
  ) {
    this.logger.setContext('PasskeyStepUpController');
    this.sessionSecret =
      config.get<string>('SESSION_SECRET') || config.get<string>('JWT_SECRET') || '';
  }

  @Post('options')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'WebAuthn options for a passkey step-up of the current session' })
  options() {
    return this.passkeyService.generateAuthenticationOptions();
  }

  @Post('verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Verify the step-up assertion; raises the session and returns a token' })
  async verify(
    @Body() body: PasskeyResponseDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    // JwtOrSessionGuard admitted a person; the resolved principal says which.
    const userId = requirePerson(principalOfRequest(req)).userId;
    // The challenge is read from Redis and consumed (see PasskeyController).
    const result = await this.passkeyService.verifyAuthenticationResponse(
      body.response as unknown as AuthenticationResponseJSON,
    );
    // A step-up never changes who is signed in: the assertion has to come
    // from a passkey of the same account.
    if (result.user.id !== userId) {
      this.logger.auth('Passkey step-up refused: passkey of another account', { userId });
      throw refusal(new ForbiddenException('This passkey belongs to another account'), 'forbidden');
    }

    const raised = result.userVerified ? [PASSKEY_AMR, 'mfa'] : [PASSKEY_AMR];
    const authn = {
      amr: [...new Set([...(req.session?.amr ?? []), ...raised])],
      passkeyAt: new Date(),
    };
    // Regenerated, as at sign-in: a raised session never keeps the id it had.
    await establishSession(req, res, { sessionSecret: this.sessionSecret, userId, ...authn });
    this.logger.auth('Passkey step-up success', { userId });

    return {
      verified: result.verified,
      amr: authn.amr,
      auth_time: Math.floor(authn.passkeyAt.getTime() / 1000),
      access_token: this.authService.generateTokenForUser(result.user, authn),
    };
  }
}
