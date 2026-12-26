import { sessionSecret } from '../../common/session-secret';
import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Req,
  Res,
  BadRequestException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { SamlEnabledGuard } from './saml-enabled.guard';
import { SamlConnectionStore } from './saml-connection.store';
import { SamlService } from './saml.service';
import { SamlAccountService, SAML_NOT_CONNECTED } from './saml-account.service';
import { LoggerService } from '../../common/logger.service';
import { completeFirstFactor } from '../session/first-factor';
import { Access } from '../../access/access.decorator';
import { emitSecurityEvent } from '../../security-events/emit';
import { reasonOfRefusal } from '../../security-events/reasons';
import { refusal, refusalMark } from '../../common/problem/refusal';
import { sameState } from '../federation/federation-state-cookie';
import { SAML_REQUEST_TTL_SECONDS } from './saml-request-store';

/**
 * The id of the AuthnRequest this browser was sent away with. The response
 * comes back as a cross-site POST from the identity provider, which a `Lax`
 * cookie does not accompany: hence `SameSite=None`. `__Host-`: Secure,
 * Path=/, no Domain.
 */
const REQUEST_COOKIE = '__Host-inite.saml';

/**
 * Public SAML 2.0 SP endpoints, gated by SAML_ENABLED.
 *
 *   GET  /v1/auth/saml/:slug/metadata → SP EntityDescriptor XML
 *   GET  /v1/auth/saml/:slug/start    → 302 to the IdP (SP-initiated AuthnRequest)
 *   POST /v1/auth/saml/:slug/acs      → consume the signed assertion, set the
 *                                       first-party session, 302 to the SPA
 *
 * The ACS is an unauthenticated cross-site POST from the IdP; its trust comes
 * from the XMLDSig signature on the assertion (validated against the
 * connection's registered IdP cert). The response must answer a request this
 * server sent, and it is honoured only in the browser that request was
 * started in, so a response obtained elsewhere signs nobody in here.
 */
@ApiTags('auth')
@UseGuards(SamlEnabledGuard)
@Controller({ path: 'auth/saml', version: '1' })
export class SamlController {
  private readonly logger = new LoggerService();
  private readonly sessionSecret: string;

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly store: SamlConnectionStore,
    private readonly saml: SamlService,
    private readonly accounts: SamlAccountService,
    private readonly config: ConfigService,
  ) {
    this.logger.setContext('SamlController');
    this.sessionSecret = sessionSecret(this.config);
  }

  @Access.public('SAML service-provider metadata of a connection')
  @Get(':slug/metadata')
  @ApiOperation({ summary: 'SAML SP metadata (EntityDescriptor) for a connection' })
  async metadata(@Param('slug') slug: string, @Res() res: Response): Promise<void> {
    const connection = await this.store.findEnabledBySlug(slug);
    res.type('application/xml').send(this.saml.metadata(connection));
  }

  @Access.public('sign-in start: sends the browser to the identity provider')
  @Get(':slug/start')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Begin SP-initiated SAML SSO — redirects to the IdP' })
  async start(
    @Param('slug') slug: string,
    @Query('returnTo') returnTo: string,
    @Res() res: Response,
  ): Promise<void> {
    const connection = await this.store.findEnabledBySlug(slug);
    const { url, requestId } = await this.saml.authorizeUrl(connection, this.safeReturnTo(returnTo));
    res.cookie(REQUEST_COOKIE, requestId, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      maxAge: SAML_REQUEST_TTL_SECONDS * 1000,
      path: '/',
    });
    res.redirect(url);
  }

  // eslint-disable-next-line max-params -- NestJS route handler (@Param/@Body/@Req/@Res)
  @Access.public('sign-in: the signed SAML assertion is the proof')
  @Post(':slug/acs')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Assertion Consumer Service — consumes the signed assertion' })
  async acs(
    @Param('slug') slug: string,
    @Body() body: { SAMLResponse?: string; RelayState?: string },
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const connection = await this.store.findEnabledBySlug(slug);
    if (!body.SAMLResponse) throw new BadRequestException('SAMLResponse is required');

    const started = (req.cookies as Record<string, string> | undefined)?.[REQUEST_COOKIE];
    res.clearCookie(REQUEST_COOKIE, { path: '/', secure: true, sameSite: 'none' });

    let userId: string;
    try {
      const { profile, requestId } = await this.saml.validate(connection, body.SAMLResponse);
      if (!sameState(started, requestId)) {
        throw refusal(new UnauthorizedException('SAML response is not bound to this browser'), 'unauthenticated', 'state_mismatch');
      }
      const normalized = this.saml.toNormalizedProfile(connection, profile);
      // Tenant-scoped: members of the connection's organisation only, never
      // a platform operator (saml-account.service.ts).
      userId = (await this.accounts.resolve(connection, normalized)).id;
    } catch (err) {
      this.logger.error(
        'SAML ACS validation failed',
        (err as Error)?.message ?? 'unknown',
        { slug },
      );
      // The event records why; the page is told only what the person can act on.
      const reason = refusalMark(err) ? reasonOfRefusal(err) : 'saml_failed';
      emitSecurityEvent({ event: 'signin.refused', door: 'saml', reason, details: { provider: slug } });
      res.redirect(this.loginUrl(reason === SAML_NOT_CONNECTED ? 'saml_not_connected' : 'saml_failed'));
      return;
    }

    // Fresh session id (no fixation), the user bound, the signed first-party
    // cookie set: the same as the social-federation callback.
    const returnTo = this.safeReturnTo(body.RelayState);
    const step = await completeFirstFactor(req, res, {
      sessionSecret: this.sessionSecret,
      userId,
      amr: ['federated', 'saml'],
      door: 'saml',
      returnTo,
    });
    this.logger.auth('SAML login complete', { slug, userId });
    res.redirect(step.pending ? step.redirectTo : returnTo);
  }

  /**
   * RelayState is reflected back by the IdP and thus attacker-influenced, so a
   * post-login redirect target is only honoured when it stays within the
   * configured frontend origin — otherwise it falls back to the frontend root.
   * Stops the ACS from becoming an open redirect.
   */
  private safeReturnTo(candidate: string | undefined): string {
    const frontend = this.config.get<string>('FRONTEND_URL', 'http://localhost:3000');
    const root = new URL('/', frontend).toString();
    if (!candidate) return root;
    try {
      const target = new URL(candidate, frontend);
      if (target.origin === new URL(frontend).origin) return target.toString();
    } catch {
      // fall through to root
    }
    return root;
  }

  private loginUrl(errorCode: string): string {
    const frontend = this.config.get<string>('FRONTEND_URL', 'http://localhost:3000');
    const url = new URL('/login', frontend);
    url.searchParams.set('federation_error', errorCode);
    return url.toString();
  }
}
