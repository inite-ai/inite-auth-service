import { sessionSecret } from '../../common/session-secret';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Optional,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { LoggerService } from '../../common/logger.service';
import { completeFirstFactor } from '../session/first-factor';
import { extractOAuthParams } from '../federation/contracts/oauth-passthrough';
import { TelegramAuthService } from './telegram-auth.service';
import { TelegramWebAppService, TELEGRAM_AMR } from './telegram-webapp.service';
import { TelegramAuthError } from './contracts/telegram-auth.error';
import { TelegramWebAppDto } from './dto/telegram-webapp.dto';
import { Access } from '../../access/access.decorator';
import { emitSecurityEvent } from '../../security-events/emit';
import { currentAttempt } from '../../security-events/attempt';
import { carriedOAuthParams, eventReason, pageCode } from '../federation/failed-sign-in';
import { SignInDoor } from '../../common/throttle/sign-in-door.decorator';
import { SignupPolicyService } from '../../common/signup/signup-policy.service';
import { challengeTokenOf, isChallengeRefusal } from '../../common/challenge/challenge-enforce';

const STATE_COOKIE = 'inite.tg_state';
const STATE_COOKIE_PATH = '/v1/auth/telegram';

/**
 * Telegram sign-in. Off unless TELEGRAM_PROVIDER_ENABLED (404 otherwise).
 *
 *   GET  /v1/auth/telegram/bots?client_id=<id>
 *        → { bots: [{ name, username }] }: whether the login page offers
 *          Telegram for this client, and with which bot.
 *   GET  /v1/auth/telegram/start?[bot=<name>&]<authorize params>
 *        → { bot_username, bot_id, auth_url }; sets the one-use state cookie.
 *          The login page renders the Login Widget with
 *          data-telegram-login=bot_username and data-auth-url=auth_url.
 *          Without `bot`, the client's own bot.
 *
 * The widget lives on the login page (FRONTEND_URL, auth.inite.ai), so its
 * callback is on that host too: a bot's /setdomain must be the host of the
 * page that embeds the widget, and the state cookie set by /start on that
 * host only comes back to a callback on the same host. auth.inite.ai/v1/*
 * reaches this API already (the login page calls it there).
 *   GET  /v1/auth/telegram/callback?tg_state=…&<Telegram's fields>
 *        → the widget's redirect: verify, link/create the user, set the
 *          first-party session, 302 to /login with the authorize params,
 *          which resumes /authorize → code → token like a Google sign-in.
 *          Every refusal is a 302 to /login too, with `federation_error`.
 *   POST /v1/auth/telegram/webapp { init_data, client_id, redirect_uri, code_challenge, … }
 *        → { code, state? } for a Mini App; redeemed at /v1/oauth/token.
 */
@ApiTags('auth')
@Controller({ path: 'auth/telegram', version: '1' })
export class TelegramAuthController {
  private readonly logger = new LoggerService();
  private readonly sessionSecret: string;

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly telegram: TelegramAuthService,
    private readonly webApp: TelegramWebAppService,
    private readonly config: ConfigService,
    // Optional: unit fixtures build the controller without it, and then no
    // challenge token is looked at.
    @Optional() private readonly signupPolicy?: SignupPolicyService,
  ) {
    this.logger.setContext('TelegramAuthController');
    this.sessionSecret = sessionSecret(this.config);
  }

  @Access.public('which Telegram bots sign people in')
  @Get('bots')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiOperation({ summary: "The Telegram bots a client's login page may offer" })
  bots(@Query('client_id') clientId?: string): { bots: Array<{ name: string; username: string }> } {
    return { bots: this.telegram.botsForClient(typeof clientId === 'string' ? clientId : '') };
  }

  @Access.public('sign-in start: sends the browser to Telegram')
  @Get('start')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Begin a Telegram Login Widget sign-in for an /authorize in flight' })
  async start(
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
    @Req() req?: Request,
  ): Promise<{ bot_username: string; bot_id: string; auth_url: string }> {
    const botName = typeof query.bot === 'string' ? query.bot : '';
    try {
      // The page's challenge token, when it sent one. It is not required
      // here, where nobody knows yet who will sign in: the callback asks for
      // it only if the sign-in creates an account.
      const challengePassed = await this.signupPolicy?.passesCreationChallenge('telegram', {
        token: challengeTokenOf(req?.headers ?? {}),
        route: 'GET /v1/auth/telegram/start',
      });
      const oauthParams = extractOAuthParams(query);
      const { state, bot } = await this.telegram.startWidget(botName, oauthParams, challengePassed === true);
      res.cookie(STATE_COOKIE, state, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        maxAge: 10 * 60 * 1000,
        path: STATE_COOKIE_PATH,
      });
      const authUrl = new URL(`${STATE_COOKIE_PATH}/callback`, this.widgetBase());
      authUrl.searchParams.set('tg_state', state);
      return { bot_username: bot.username, bot_id: bot.botId, auth_url: authUrl.toString() };
    } catch (err) {
      throw this.httpError(err);
    }
  }

  @Access.public("sign-in: Telegram's signed answer is the proof")
  @Get('callback')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Login Widget redirect target: links/creates the user' })
  async callback(
    @Query() query: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const browserState = (req.cookies as Record<string, string> | undefined)?.[STATE_COOKIE];
    res.clearCookie(STATE_COOKIE, { path: STATE_COOKIE_PATH });
    let result;
    try {
      result = await this.telegram.completeWidget(query, browserState);
    } catch (err) {
      // This is a top-level navigation: whatever went wrong, the person lands
      // on the login page, with the request they were in the middle of when
      // the state was read, so the page still offers the ways in.
      const oauthParams = carriedOAuthParams(err);
      // A new account without the challenge solved: back to the page, which
      // shows the challenge and the button again.
      if (isChallengeRefusal(err)) {
        res.redirect(this.loginUrl(oauthParams, 'challenge_required'));
        return;
      }
      const reason =
        err instanceof TelegramAuthError ? err.reason : eventReason(err, 'telegram_failed');
      if (err instanceof TelegramAuthError || err instanceof HttpException) {
        this.logger.warn('Telegram widget sign-in refused', { reason });
      } else {
        this.logger.error('Telegram widget callback failed', (err as Error)?.message ?? 'unknown');
      }
      // A more specific refusal of this request (a sign-up limit) is already written.
      if (!currentAttempt()?.refusalRecorded) {
        emitSecurityEvent({ event: 'signin.refused', door: 'telegram', reason });
      }
      res.redirect(this.loginUrl(oauthParams, pageCode(err, 'telegram_failed')));
      return;
    }
    const returnTo = this.loginUrl(result.oauthParams);
    const step = await completeFirstFactor(req, res, {
      sessionSecret: this.sessionSecret,
      userId: result.user.id,
      amr: TELEGRAM_AMR,
      door: 'telegram',
      returnTo,
    });
    res.redirect(step.pending ? step.redirectTo : returnTo);
  }

  @Access.public("sign-in: the Telegram web app's signed init data is the proof")
  @Post('webapp')
  @SignInDoor('telegram')
  @HttpCode(200)
  // A Mini App signs in once per open; 30/min per IP covers a shared NAT.
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({ summary: 'Exchange Mini App initData for an authorization code' })
  async webapp(@Body() body: TelegramWebAppDto) {
    try {
      // A Mini App is the product's page inside Telegram: it has no screen of
      // this server's and cannot show the challenge a new account answers on
      // the hosted pages. What it brings is initData signed for the client's
      // bot; an account it creates counts against the sign-up ceilings.
      return await this.webApp.issueCode(body, {
        noPage: true,
        route: 'POST /v1/auth/telegram/webapp',
      });
    } catch (err) {
      throw this.httpError(err);
    }
  }

  /** A refusal as an OAuth-shaped error; the reason is a fixed code, never the payload. */
  private httpError(err: unknown): unknown {
    if (!(err instanceof TelegramAuthError)) return err;
    this.logger.warn('Telegram sign-in refused', { reason: err.reason });
    if (err.reason === 'unknown_bot' || err.reason === 'bot_not_bound') {
      return new BadRequestException({ error: 'invalid_request', error_description: err.reason });
    }
    return new UnauthorizedException({ error: 'access_denied', error_description: err.reason });
  }

  /**
   * Where the widget's callback lives: the login page's own host. Telegram
   * refuses a widget whose page is not the bot's domain («Bot domain
   * invalid»), and the state cookie /start set there would not reach a
   * callback on the API host (auth-api.inite.ai).
   */
  private widgetBase(): string {
    return this.config.get<string>('FRONTEND_URL', 'http://localhost:3000');
  }

  /** Frontend /login carrying the authorize params, as the federation callback does. */
  private loginUrl(oauthParams: Record<string, string>, errorCode?: string): string {
    const frontend = this.config.get<string>('FRONTEND_URL', 'http://localhost:3000');
    const url = new URL('/login', frontend);
    for (const [k, v] of Object.entries(oauthParams)) url.searchParams.set(k, v);
    if (errorCode) url.searchParams.set('federation_error', errorCode);
    return url.toString();
  }
}
