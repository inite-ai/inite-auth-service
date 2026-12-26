import { sessionSecret } from '../common/session-secret';
import { SESSION_COOKIE } from '../common/session-cookie';
import {
  Controller,
  Post,
  Body,
  UseGuards,
  Req,
  Res,
  Optional,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { Request, Response as ExpressResponse } from 'express';
import * as signature from 'cookie-signature';
import { AuthService } from './auth.service';
import { LoginEmailThrottlerGuard } from './guards/login-throttler.guard';
import { IpFloodGuard } from './guards/ip-flood.guard';
import { LoginSubnetGuard } from './guards/login-subnet.guard';
import { LoggerService } from '../common/logger.service';
import { IdentityEmailService } from '../identity/identity-email.service';
import { swallow } from '../common/fire-and-forget';
import { RegisterWithPasswordDto } from './dto/register-with-password.dto';
import { LoginWithPasswordDto } from './dto/login-with-password.dto';
import { ChallengeGuard, RequiresChallenge } from '../common/challenge/challenge.guard';
import { SendMagicLinkDto } from './dto/send-magic-link.dto';
import { RequestPasswordResetDto } from './dto/request-password-reset.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { stampSession } from './session/session-cutoff';
import * as crypto from 'crypto';
import { establishSession } from './session/establish-session';
import { VerifyMagicLinkDto } from './dto/verify-magic-link.dto';
import { Access } from '../access/access.decorator';
import { SignInDoor } from '../common/throttle/sign-in-door.decorator';

const LINK_REQUESTER_COOKIE = 'inite.ml';

/**
 * The one answer of a password sign-up, whether the address was new, already
 * registered or waiting to be verified. What happened is said by mail, to
 * the address, where only its owner reads it.
 */
export const SIGNUP_ANSWER = {
  success: true,
  verification: 'pending',
  message: 'Check your mailbox: if this address can be registered, a link to confirm it is on its way.',
} as const;

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  private readonly logger = new LoggerService();
  private readonly sessionSecret: string;

  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    @Optional() private readonly identityEmail?: IdentityEmailService,
  ) {
    this.logger.setContext('AuthController');
    this.sessionSecret = sessionSecret(configService);
  }

  // ==================== Password Auth (Legacy) ====================

  @Access.public('sign-up with a password')
  @Post('password/register')
  @RequiresChallenge('signup', 'signup')
  @UseGuards(ChallengeGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async registerWithPassword(
    @Body() body: RegisterWithPasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: ExpressResponse,
  ) {
    const result = await this.authService.registerWithPassword(
      body.email,
      body.password,
      body.name,
    );
    // The one mail this causes is not waited for: how long the mail server
    // takes must not tell a new address from a known one.
    if (result.userId) {
      void this.identityEmail?.sendVerificationBestEffort(result.userId).catch(swallow(this.logger, 'verification mail'));
    } else if (result.verifiedOwner) {
      void this.authService.noticeAlreadyRegistered(body.email).catch(swallow(this.logger, 'already-registered mail'));
    }

    // Not a sign-in: no token and no `userId` in the session, so nothing
    // that follows can tell whether an account was created. The session
    // only remembers which sign-up this browser started. `own` needs a JSON
    // body: a form posted from another site cannot send one, so another
    // site cannot make this browser the one that "chose the password".
    if (req.session) {
      req.session.signup = {
        userId: result.userId,
        own: result.own && !!req.is('application/json'),
        email: body.email,
      };
      await new Promise<void>((resolve, reject) => {
        req.session.save((err: unknown) => (err ? reject(err) : resolve()));
      });
      // Set by hand, as at sign-in: the session middleware leaves a `Secure`
      // cookie out when it does not see the proxy's TLS.
      res.cookie(SESSION_COOKIE, 's:' + signature.sign(req.session.id, this.sessionSecret), {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        maxAge: 7 * 24 * 60 * 60 * 1000,
        path: '/',
      });
    }

    return SIGNUP_ANSWER;
  }

  @Access.public('sign-in: the password is the proof')
  @Post('password/login')
  @SignInDoor('password')
  // Per address (@Throttle), per account (LoginEmailThrottlerGuard), per
  // address across accounts (IpFloodGuard) and per network (LoginSubnetGuard).
  @RequiresChallenge('signin', 'login')
  @UseGuards(LoginEmailThrottlerGuard, IpFloodGuard, LoginSubnetGuard, ChallengeGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async loginWithPassword(
    @Body() body: LoginWithPasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: ExpressResponse,
  ) {
    const result = await this.authService.loginWithPassword(
      body.email,
      body.password,
    );

    if (req.session) {
      const userId = result.user.id;
      // The sign-up this browser started outlives the new session when it
      // is for this account: signing in before following the link does not
      // make the browser a stranger to its own sign-up.
      const signup = req.session.signup?.userId === userId ? req.session.signup : undefined;

      await new Promise<void>((resolve, reject) => {
        req.session.regenerate((err: unknown) => {
          if (err) {
            this.logger.error('Session regenerate error', err instanceof Error ? err.message : String(err), { action: 'login' });
            reject(err);
            return;
          }

          req.session.userId = userId;
          if (signup) req.session.signup = signup;
          stampSession(req.session);
          // Password login → 'pwd' AMR.
          req.session.amr = ['pwd'];

          req.session.save((saveErr: unknown) => {
            if (saveErr) {
              this.logger.error('Session save error', saveErr instanceof Error ? saveErr.message : String(saveErr), { action: 'login' });
              reject(saveErr);
            } else {
              this.logger.session('Regenerated and saved', {
                sessionId: req.session.id,
                userId: req.session.userId,
              });

              // Manually set signed session cookie
              const signedSessionId = 's:' + signature.sign(req.session.id, this.sessionSecret);
              res.cookie(SESSION_COOKIE, signedSessionId, {
                httpOnly: true,
                secure: true,
                sameSite: 'lax',
                maxAge: 7 * 24 * 60 * 60 * 1000,
                path: '/',
              });

              this.logger.session('Cookie set');
              resolve();
            }
          });
        });
      });
    } else {
      this.logger.error('No session object available', undefined, { action: 'login' });
    }

    this.authService.notifyNewDeviceIfNeeded(result.user.id, {
      userAgent: req.get('user-agent') || req.headers['user-agent'],
      ip: req.ip || req.socket?.remoteAddress,
    }).catch(swallow(this.logger, 'new-device notification'));

    return {
      access_token: result.accessToken,
      user: {
        id: result.user.id,
        did: result.user.did,
        email: result.user.email,
        name: result.user.name,
      },
    };
  }

  // ==================== Magic Link Auth ====================

  @Access.public('sign-in start: mails a link to the address given')
  @Post('email/send-magic-link')
  // Per IP (the global throttler), per address (LoginEmailThrottlerGuard) and
  // per IP across addresses (IpFloodGuard): a sign-in link mints an account,
  // and on the customer lane a membership, so it is capped like a login.
  @RequiresChallenge('signup', 'magic_link')
  @UseGuards(LoginEmailThrottlerGuard, IpFloodGuard, ChallengeGuard)
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  async sendMagicLink(@Body() body: SendMagicLinkDto, @Res({ passthrough: true }) res: ExpressResponse) {
    // Remember the asking browser: the link resumes its OAuth continuation
    // only where this cookie comes back (magic-link.service.ts).
    const requester = crypto.randomBytes(32).toString('base64url');
    res.cookie(LINK_REQUESTER_COOKIE, requester, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 15 * 60 * 1000,
      path: '/',
    });
    await this.authService.sendMagicLink(body.email, body.oauthParams, requester);
    this.logger.auth('Magic link sent', { hasOAuthFlow: !!body.oauthParams?.clientId });
    return {
      success: true,
      message: 'Magic link sent to your email',
    };
  }

  /**
   * A sign-in link is used by a POST the person makes from the page the link
   * opens (one click). Fetching the link — a mail scanner, a preview, an
   * image tag on another site — uses nothing and signs nobody in.
   */
  @Access.public('sign-in: the mailed token is the proof')
  @Post('email/verify')
  @SignInDoor('magic_link')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async verifyMagicLink(
    @Body() body: VerifyMagicLinkDto,
    @Req() req: Request,
    @Res() res: ExpressResponse,
  ) {
    const requester = (req.cookies as Record<string, string> | undefined)?.[LINK_REQUESTER_COOKIE];
    const result = await this.authService.verifyMagicLink(body.token, requester);
    res.clearCookie(LINK_REQUESTER_COOKIE, { path: '/' });

    // A new session, never the one the browser arrived with.
    await establishSession(req, res, {
      sessionSecret: this.sessionSecret,
      userId: result.user.id,
      amr: ['magic-link'],
    });

    this.authService.notifyNewDeviceIfNeeded(result.user.id, {
      userAgent: req.get('user-agent') || req.headers['user-agent'],
      ip: req.ip || req.socket?.remoteAddress,
    }).catch(swallow(this.logger, 'new-device notification'));

    return res.json({
      access_token: result.accessToken,
      user: {
        id: result.user.id,
        did: result.user.did,
        email: result.user.email,
        name: result.user.name,
      },
      is_new_user: result.isNewUser,
      oauth_params: result.oauthParams,
    });
  }

  // ==================== Password Reset ====================

  @Access.public('mails a reset link to the address given')
  @Post('password/reset-request')
  @RequiresChallenge('signin', 'password_reset')
  @UseGuards(LoginEmailThrottlerGuard, ChallengeGuard)
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  async requestPasswordReset(@Body() body: RequestPasswordResetDto) {
    await this.authService.requestPasswordReset(body.email, body.oauthParams);
    this.logger.auth('Password reset requested');
    return {
      success: true,
      message: 'If an account exists with this email, a password reset link has been sent.',
    };
  }

  @Access.public('the mailed reset token is the proof')
  @Post('password/reset')
  async resetPassword(
    @Body() body: ResetPasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: ExpressResponse,
  ) {
    const result = await this.authService.resetPassword(body.token, body.password);

    // A new session, never the one the browser arrived with: the id it came
    // with may be one somebody else knows, or the session of another account.
    await establishSession(req, res, {
      sessionSecret: this.sessionSecret,
      userId: result.user.id,
      // What was proven is the mailed link. The password is the one this
      // request chose, which is not knowledge of anything: `pwd` here, with
      // a mailed code on top, would read as two factors (step-up.service.ts).
      amr: ['magic-link'],
    });
    if (req.session) this.logger.session('Set after password reset', { userId: result.user.id });

    this.logger.auth('Password reset successful', { userId: result.user.id });

    return {
      access_token: result.accessToken,
      user: {
        id: result.user.id,
        did: result.user.did,
        email: result.user.email,
        name: result.user.name,
      },
      // The /authorize flow the reset was requested from, if any — the SPA
      // resumes it so an invitee lands back in the client app signed in.
      oauth_params: result.oauthParams,
    };
  }
}
