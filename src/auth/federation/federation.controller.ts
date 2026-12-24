import { SESSION_COOKIE } from '../../common/session-cookie';
import {
  Controller,
  Get,
  Param,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import * as signature from 'cookie-signature';
import { FederationService } from './federation.service';
import { FederationEmailConflictError } from './contracts/federation-email-conflict.error';
import { LoggerService } from '../../common/logger.service';
import { extractOAuthParams } from './contracts/oauth-passthrough';
import { stampSession } from '../session/session-cutoff';
import { sameState, STATE_COOKIE } from './federation-state-cookie';
import { Access } from '../../access/access.decorator';
import { emitSecurityEvent } from '../../security-events/emit';

/**
 * Social login / external IdP federation endpoints.
 *
 *   GET /v1/auth/oauth/:provider/start    → 302 to the provider
 *   GET /v1/auth/oauth/:provider/callback → links/creates a user, sets the
 *                                           first-party session, 302 to the SPA
 *
 * :provider is one of the enabled connectors: google, github, oidc.
 */
@ApiTags('auth')
@Controller({ path: 'auth/oauth', version: '1' })
export class FederationController {
  private readonly logger = new LoggerService();
  private readonly sessionSecret: string;


  constructor(
    private readonly federation: FederationService,
    private readonly config: ConfigService,
  ) {
    this.logger.setContext('FederationController');
    this.sessionSecret =
      this.config.get<string>('SESSION_SECRET') ||
      this.config.get<string>('JWT_SECRET') ||
      '';
  }

  @Access.public('which sign-in providers are switched on')
  @Get('providers')
  @ApiOperation({ summary: 'List enabled social login providers' })
  listProviders() {
    return { providers: this.federation.getEnabledProviders() };
  }

  @Access.public('sign-in start: sends the browser to the provider')
  @Get(':provider/start')
  // Per-IP cap on starting a federated login (cheap, but stops abuse of the
  // redirect/state machinery). 20/min is generous for real users.
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Begin social login — redirects to the provider' })
  async start(
    @Param('provider') provider: string,
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ): Promise<void> {
    const oauthParams = extractOAuthParams(query);
    const { url, state } = await this.federation.getAuthorizationUrl(provider, {
      returnTo: this.loginUrl(oauthParams),
      oauthParams,
    });
    // The callback is honoured only in the browser that started the flow.
    res.cookie(STATE_COOKIE, state, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 10 * 60 * 1000,
      path: '/',
    });
    res.redirect(url);
  }

  // eslint-disable-next-line max-params -- NestJS route handler (parameters are @Body/@Req/@Res/@Param/@Query)
  @Access.public("sign-in: the provider's code and this browser's state are the proof")
  @Get(':provider/callback')
  // The provider redirect target: code exchange + a DB write. Cap per-IP so a
  // flood of forged callbacks can't hammer the token endpoints.
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Provider redirect target — links/creates the user' })
  async callback(
    @Param('provider') provider: string,
    @Query() query: { code?: string; state?: string; error?: string },
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    let result;
    try {
      const started = (req.cookies as Record<string, string> | undefined)?.[STATE_COOKIE];
      res.clearCookie(STATE_COOKIE, { path: '/', secure: true });
      if (!sameState(started, query.state)) throw new Error('state is not bound to this browser');
      result = await this.federation.handleCallback(provider, query);
    } catch (err) {
      const code =
        err instanceof FederationEmailConflictError
          ? 'email_conflict'
          : 'federation_failed';
      this.logger.error(
        'Federation callback failed',
        (err as Error)?.message ?? 'unknown',
        { provider },
      );
      emitSecurityEvent({ event: 'signin.refused', door: 'federation', reason: code, details: { provider } });
      res.redirect(this.loginUrl({}, code));
      return;
    }

    await this.establishSession(req, res, result.user.id);

    this.logger.auth('Federated login complete', {
      provider,
      userId: result.user.id,
      isNewUser: result.isNewUser,
    });

    res.redirect(result.returnTo);
  }

  /**
   * Regenerate the session (fresh id, no fixation), bind the user, and set the
   * signed first-party cookie — same shape as the magic-link / password flows.
   */
  private async establishSession(
    req: Request,
    res: Response,
    userId: string,
  ): Promise<void> {
    const session = req.session;
    if (!session) return;
    await new Promise<void>((resolve, reject) => {
      session.regenerate((err) => {
        if (err) return reject(err);
        session.userId = userId;
        stampSession(session);
        // RFC 8176 has no dedicated "federated" value; reflect that the
        // assertion came from an external IdP.
        session.amr = ['federated'];
        session.save((saveErr) => {
          if (saveErr) return reject(saveErr);
          const signed = 's:' + signature.sign(session.id, this.sessionSecret);
          res.cookie(SESSION_COOKIE, signed, {
            httpOnly: true,
            secure: true,
            sameSite: 'lax',
            maxAge: 7 * 24 * 60 * 60 * 1000,
            path: '/',
          });
          resolve();
        });
      });
    });
  }


  /** Frontend login URL, carrying any OAuth-continuation params + error code. */
  private loginUrl(
    oauthParams: Record<string, string>,
    errorCode?: string,
  ): string {
    const frontend = this.config.get<string>(
      'FRONTEND_URL',
      'http://localhost:3000',
    );
    const url = new URL('/login', frontend);
    for (const [k, v] of Object.entries(oauthParams)) {
      url.searchParams.set(k, v);
    }
    if (errorCode) url.searchParams.set('federation_error', errorCode);
    return url.toString();
  }
}
