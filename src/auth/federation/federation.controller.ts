import { sessionSecret } from '../../common/session-secret';
import {
  Controller,
  Get,
  Param,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { FederationService } from './federation.service';
import { FederationEmailConflictError } from './contracts/federation-email-conflict.error';
import { LoggerService } from '../../common/logger.service';
import { extractOAuthParams } from './contracts/oauth-passthrough';
import { completeFirstFactor } from '../session/first-factor';
import { sameState, STATE_COOKIE } from './federation-state-cookie';
import { Access } from '../../access/access.decorator';
import { emitSecurityEvent } from '../../security-events/emit';
import { currentAttempt } from '../../security-events/attempt';
import { refusal } from '../../common/problem/refusal';
import { carriedOAuthParams, eventReason, pageCode } from './failed-sign-in';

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
    this.sessionSecret = sessionSecret(this.config);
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
      if (!sameState(started, query.state)) {
        throw refusal(new UnauthorizedException('state is not bound to this browser'), 'unauthenticated', 'state_mismatch');
      }
      result = await this.federation.handleCallback(provider, query);
    } catch (err) {
      const conflict = err instanceof FederationEmailConflictError;
      const code = conflict ? 'email_conflict' : pageCode(err, 'federation_failed');
      // The event records why; the page is told only what the person can act on.
      const reason = conflict ? 'email_conflict' : eventReason(err, 'federation_failed');
      this.logger.error(
        'Federation callback failed',
        (err as Error)?.message ?? 'unknown',
        { provider },
      );
      // A more specific refusal of this request (a sign-up limit) is already written.
      if (!currentAttempt()?.refusalRecorded) {
        emitSecurityEvent({ event: 'signin.refused', door: 'federation', reason, details: { provider } });
      }
      // With the request it was for, so the page still offers the ways in.
      res.redirect(this.loginUrl(carriedOAuthParams(err), code));
      return;
    }

    // Fresh session id (no fixation), the user bound, the signed first-party
    // cookie set. RFC 8176 has no dedicated "federated" value; the assertion
    // came from an external IdP.
    const step = await completeFirstFactor(req, res, {
      sessionSecret: this.sessionSecret,
      userId: result.user.id,
      amr: ['federated'],
      door: 'federation',
      returnTo: result.returnTo,
    });
    if (step.pending) {
      res.redirect(step.redirectTo);
      return;
    }

    this.logger.auth('Federated login complete', {
      provider,
      userId: result.user.id,
      isNewUser: result.isNewUser,
    });

    res.redirect(result.returnTo);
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
