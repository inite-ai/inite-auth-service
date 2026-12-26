import { sessionSecret } from '../common/session-secret';
import { AcceptsAuthResourceToken } from './token-use';
import {
  Controller,
  Post,
  Get,
  Body,
  UseGuards,
  Req,
  Res,
  HttpCode,
  ForbiddenException,
  HttpException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { PasskeyService } from './passkey.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RecentAuthGuard } from './recent-auth.guard';
import { LoggerService } from '../common/logger.service';
import { swallow } from '../common/fire-and-forget';
import { CurrentUser, CurrentUserId } from './decorators/current-user.decorator';
import type { AuthenticatedUser } from './authenticated-user';
import { SettingsService } from '../common/settings/settings.service';
import { operatorNeedsPasskey, PASSKEY_STEP_UP_REQUIRED } from './operator-assurance';
import { completeFirstFactor } from './session/first-factor';
import { PasskeyResponseDto } from './dto/passkey-response.dto';
import { PasskeyAuthenticationOptionsDto } from './dto/passkey-authentication-options.dto';
import { DeletePasskeyDto } from './dto/delete-passkey.dto';
import { PasskeyNoticeService } from './passkey-notice.service';
import { authenticationResponseOf, registrationResponseOf } from './passkey-response';
import { Access } from '../access/access.decorator';
import { SignInDoor } from '../common/throttle/sign-in-door.decorator';
import { requestContext } from '../common/request-context';
import { emitSecurityEvent } from '../security-events/emit';
import { reasonOfRefusal } from '../security-events/reasons';

@ApiTags('auth')
@Access.person()
@Controller({ path: 'auth', version: '1' })
export class PasskeyController {
  private readonly logger = new LoggerService();
  private readonly sessionSecret: string;

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly authService: AuthService,
    private readonly passkeyService: PasskeyService,
    private readonly config: ConfigService,
    // Optional: unit fixtures build the controller without it (rule off).
    @Optional() private readonly settings?: SettingsService,
    @Optional() private readonly notice?: PasskeyNoticeService,
  ) {
    this.logger.setContext('PasskeyController');
    this.sessionSecret = sessionSecret(this.config);
  }

  // ==================== Passkey Auth (WebAuthn) ====================

  // There is no unauthenticated way to create an account with a passkey.
  // POST /passkey/prepare-registration used to take any email that was not
  // yet registered, create the account with emailVerified: true, start a
  // session and hand back a token — before the email was proven and before a
  // passkey existed. Anyone could claim somebody else's address, and any RP
  // trusting email_verified would treat them as its owner. A new passkey
  // account now starts with the email one-time code (/auth/otp/request +
  // /auth/otp/verify), which proves the address and creates the account, and
  // then registers the passkey through the authenticated endpoints below.

  @Post('passkey/registration/options')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, RecentAuthGuard)
  async generateRegistrationOptions(
    @CurrentUserId() userId: string,
    @CurrentUser() principal?: AuthenticatedUser,
  ) {
    this.assertMayAddPasskey(principal);
    this.logger.auth('Passkey registration options requested', { userId });
    return await this.passkeyService.generateRegistrationOptions(userId);
  }

  @Post('passkey/registration/verify')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, RecentAuthGuard)
  async verifyRegistration(
    @CurrentUserId() userId: string,
    @Body() body: PasskeyResponseDto,
    @CurrentUser() principal?: AuthenticatedUser,
  ) {
    this.assertMayAddPasskey(principal);
    // body.challenge is intentionally ignored — the expected challenge is
    // read from server-side Redis where it was stored by the options
    // endpoint. Trusting client-supplied challenge defeats WebAuthn replay
    // protection.
    // A malformed answer is refused before the service and the library see
    // it, and is recorded like any other refused ceremony.
    const result = await Promise.resolve()
      .then(() =>
        this.passkeyService.verifyRegistrationResponse(userId, registrationResponseOf(body.response), {
          // The browser the passkey is made in names it in the account's list.
          userAgent: requestContext.get()?.userAgent,
        }),
      )
      .catch((error: unknown) => {
        // A refused ceremony is recorded against the account that tried it.
        if (error instanceof HttpException && error.getStatus() < 500) {
          emitSecurityEvent({
            event: 'passkey.refused',
            door: 'passkey',
            subjectUserId: userId,
            actor: { kind: 'person', userId },
            reason: reasonOfRefusal(error),
          });
        }
        throw error;
      });
    this.logger.auth('Passkey registered', { userId, verified: result.verified });
    if (result.verified) await this.notice?.changed(userId, 'added', result.passkeyId);
    return result;
  }

  /**
   * Under OPERATOR_REQUIRES_PASSKEY a passkey is what makes an operator, so
   * an operator account gets a new one only from a session that already has a
   * fresh passkey ceremony. Otherwise a password alone would be enough again:
   * sign in, add a passkey, step up with it. (An account promoted to operator
   * registers its passkey before the promotion.)
   */
  private assertMayAddPasskey(principal: AuthenticatedUser | undefined): void {
    if (principal?.kind !== 'user') return;
    if (!operatorNeedsPasskey(this.settings, principal, { passkeyAt: principal.passkeyAt })) return;
    throw new ForbiddenException({
      error: PASSKEY_STEP_UP_REQUIRED,
      message: 'An operator account adds a passkey only from a passkey session',
      error_description: 'An operator account adds a passkey only from a passkey session',
      acr_values: 'phr',
    });
  }

  @Access.public('sign-in start: a passkey challenge')
  @Post('passkey/authentication/options')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async generateAuthenticationOptions(
    // `email` is accepted for old clients and ignored: scoping the challenge
    // to it returned that address's credential ids, which told anyone asking
    // whether an email has an account with a passkey.
    @Body() _body: PasskeyAuthenticationOptionsDto,
  ) {
    return await this.passkeyService.generateAuthenticationOptions();
  }

  @Access.public('sign-in: the passkey assertion is the proof')
  @Post('passkey/authentication/verify')
  @SignInDoor('passkey')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async verifyAuthentication(
    @Body() body: PasskeyResponseDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    // body.challenge ignored — see verifyRegistration for rationale.
    const result = await this.passkeyService.verifyAuthenticationResponse(
      authenticationResponseOf(body.response),
    );

    // The ceremony's time rides the session and the token (issue #363).
    const authn = {
      amr: result.userVerified ? ['fido', 'mfa'] : ['fido'],
      passkeyAt: new Date(),
    };
    const accessToken = this.authService.generateTokenForUser(result.user, authn);

    // The same session contract as OTP, wallet and federation: regenerate
    // (no fixation), bind, set the signed cookie. Setting req.session.userId
    // in place kept whatever session id the browser arrived with.
    // `mfa` only when the authenticator verified the user (biometric or PIN):
    // a bare touch proves possession of the key, not who is holding it.
    // Without that verification the passkey is one factor, and an account
    // with two-factor on owes its second step (session/first-factor.ts).
    const step = await completeFirstFactor(req, res, {
      sessionSecret: this.sessionSecret,
      userId: result.user.id,
      door: 'passkey',
      ...authn,
    });
    if (step.pending) return step.answer;

    this.authService.notifyNewDeviceIfNeeded(result.user.id, {
      userAgent: req.get('user-agent') || req.headers['user-agent'],
      ip: req.ip || req.socket?.remoteAddress,
    }).catch(swallow(this.logger, 'new-device notification'));

    this.logger.auth('Passkey authentication success', { userId: result.user.id });

    return {
      verified: result.verified,
      access_token: accessToken,
      user: {
        id: result.user.id,
        did: result.user.did,
        email: result.user.email,
        name: result.user.name,
      },
    };
  }

  @AcceptsAuthResourceToken()
  @Access.person({ audience: 'auth-resource' })
  @Get('passkey/list')
  @UseGuards(JwtAuthGuard)
  async listPasskeys(@CurrentUserId() userId: string) {
    return await this.passkeyService.getUserPasskeys(userId);
  }

  @Post('passkey/delete')
  @UseGuards(JwtAuthGuard, RecentAuthGuard)
  async deletePasskey(
    @CurrentUserId() userId: string,
    @Body() body: DeletePasskeyDto,
  ) {
    await this.passkeyService.deletePasskey(userId, body.passkeyId);
    this.logger.auth('Passkey deleted', { userId, passkeyId: body.passkeyId });
    await this.notice?.changed(userId, 'removed', body.passkeyId);
    return { success: true };
  }
}
