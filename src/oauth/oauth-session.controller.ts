import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Query,
  Body,
  Res,
  Req,
  UseGuards,
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Response, Request } from 'express';
import { ClientIdThrottlerGuard } from './client-throttler.guard';
import { OAuthService } from './oauth.service';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { OAuthTokenIssuerService } from './oauth-token-issuer.service';
import { OAuthOriginsService } from './oauth-origins.service';
import { AuthService } from '../auth/auth.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { JwtOrSessionGuard } from '../auth/guards/jwt-or-session.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { LoggerService } from '../common/logger.service';
import { CreateCodeInput } from './dto/create-code.input';
import { BackchannelLogoutService } from './backchannel-logout.service';
import { StepUpService } from './step-up.service';
import { sessionAuthn } from '../auth/session/session-authn';
import { ApiKeysService } from './api-keys.service';
import { ConsentService } from './consent.service';
import { AgentsService } from './agents.service';
import { resolvePostLogoutRedirect } from './logout-redirect';
import { authorizationIssuer } from './authorize-redirect';
import { assertS256Method } from './pkce-method';
import { withWalletScopeGrant } from './wallet-grant';
import { clearSessionCookies } from '../common/session-cookie';
import { introspectedRoleClaims } from './org-claims';


@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthSessionController {
  private readonly logger = new LoggerService();

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly oauthService: OAuthService,
    private readonly clientRegistry: OAuthClientRegistryService,
    private readonly tokenIssuer: OAuthTokenIssuerService,
    private readonly origins: OAuthOriginsService,
    private readonly authService: AuthService,
    private readonly backchannelLogout: BackchannelLogoutService,
    private readonly stepUp: StepUpService,
    private readonly apiKeys: ApiKeysService,
    private readonly consent: ConsentService,
    private readonly agents: AgentsService,
  ) {
    this.logger.setContext('OAuthSessionController');
  }

  /**
   * User info endpoint (OIDC)
   */
  @Get('userinfo')
  @UseGuards(JwtAuthGuard)
  async userinfo(@CurrentUser() principal: AuthenticatedUser) {
    if (principal.kind !== 'user') throw new UnauthorizedException('user access token required');
    // The grant (client and scope) decides first-party claims such as telegram_id.
    return await this.oauthService.getUserInfo(principal.userId, {
      clientId: principal.clientId,
      scope: principal.scope,
    });
  }

  /**
   * Token revocation endpoint
   *
   * Keyed per client_id so one misbehaving client can't starve revoke
   * for the rest. 30/min lets legitimate "user logged out, revoke all
   * their refresh tokens" cleanup run through; an attacker burning
   * credentials trying to guess valid tokens trips the limit fast.
   */
  @Post('revoke')
  @UseGuards(ClientIdThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async revoke(
    @Body('token') token: string,
    @Body('client_id') clientId: string,
    @Body('client_secret') clientSecret: string,
  ) {
    if (!token) throw new BadRequestException('token is required');

    await this.clientRegistry.validateClientWithSecret(clientId, clientSecret);
    await this.tokenIssuer.revokeToken(token, clientId);

    this.logger.oauth('Token revoked', { clientId });
    return { success: true };
  }

  /**
   * Token introspection endpoint (RFC 7662)
   *
   * Per-client throttle for the same reason as /revoke. 60/min — more
   * generous because RSes legitimately introspect on every request and
   * cache only briefly.
   */
  @Post('introspect')
  @UseGuards(ClientIdThrottlerGuard)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async introspect(
    @Body('token') token: string,
    @Body('client_id') clientId: string,
    @Body('client_secret') clientSecret: string,
  ) {
    if (!token) throw new BadRequestException('token is required');

    await this.clientRegistry.validateClientWithSecret(clientId, clientSecret);

    try {
      const payload = await this.authService.verifyToken(token);
      return {
        active: true,
        sub: payload.sub,
        client_id: payload.aud,
        scope: payload.scope || '',
        exp: payload.exp,
        iat: payload.iat,
        iss: payload.iss,
        // Tenant/role context so an introspecting RS resolves the same
        // principal as a local JWT verify (org→tenant, sub→user).
        ...(payload.org ? { org: payload.org, org_id: payload.org_id } : {}),
        ...introspectedRoleClaims(payload),
        // RFC 9449 §6.1: surface the JWK thumbprint so an RS that
        // happens to call introspect (rare for M2M, but legal) can
        // also verify sender-constraint.
        ...(payload.cnf ? { cnf: payload.cnf, token_type: 'DPoP' } : { token_type: 'Bearer' }),
      };
    } catch {
      // Not one of our JWTs — maybe a long-lived opaque API key.
      const apiKeyClaims = await this.apiKeys.introspectionClaims(token);
      return apiKeyClaims ? { active: true, ...apiKeyClaims } : { active: false };
    }
  }

  /**
   * Logout endpoint
   */
   
  @Get('logout')
  async logout(
    @Query() query: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // Capture identity + session id BEFORE we destroy the session,
    // so back-channel logout has something to put in `sub`/`sid`.
    const sid: string | undefined = req.session?.id;
    const userId = req.session?.userId;
    const userDid = userId ? await this.resolveUserDid(userId) : null;

    await this.destroySession(req);
    clearSessionCookies(res);
    if (userDid) this.fanOutBackchannel(userDid, sid);

    const target = await this.resolveLogoutRedirect(query);
    return res.redirect(target ?? (this.oauthService.getFrontendUrl() || '/'));
  }

  /** Best-effort user DID lookup (never throws — logout must always proceed). */
  private async resolveUserDid(userId: string): Promise<string | null> {
    try {
      return await this.oauthService.getUserDid(userId);
    } catch (e: unknown) {
      this.logger.warn(
        `Logout: could not resolve userDid: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }

  /** Destroy the session (resolves even on error so logout can't hang). */
  private async destroySession(req: Request): Promise<void> {
    if (!req.session) return;
    await new Promise<void>((resolve) => {
      req.session.destroy((err) => {
        if (err) this.logger.error('Session destroy error', err.message);
        else this.logger.session('Destroyed on logout');
        resolve();
      });
    });
  }

  /**
   * Fire-and-forget back-channel logout to RPs with backchannel_logout_uri.
   * Bounded by a per-call timeout in the service so a slow RP can't delay
   * the user's redirect.
   */
  private fanOutBackchannel(userDid: string, sid: string | undefined): void {
    this.backchannelLogout
      .endRelyingPartySessions({ userDid, sid })
      .then(({ notified, revoked }) =>
        this.logger.session('Back-channel logout fan-out', {
          recipients: notified,
          refreshTokensRevoked: revoked,
          sub: userDid,
        }),
      )
      .catch((e) =>
        this.logger.warn(
          `Back-channel fan-out error: ${e?.message ?? 'unknown'}`,
        ),
      );
  }

  /**
   * The post-logout redirect, bound to the client that asks (client_id or
   * id_token_hint); null if unsafe (logout-redirect.ts).
   */
  private async resolveLogoutRedirect(query: Record<string, unknown>): Promise<string | null> {
    const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
    const target = await resolvePostLogoutRedirect(
      {
        postLogoutRedirectUri: str(query.post_logout_redirect_uri),
        state: str(query.state),
        clientId: str(query.client_id),
        idTokenHint: str(query.id_token_hint),
      },
      {
        findClient: (id) => this.clientRegistry.validateClient(id).catch(() => null),
        hintClientId: (t) => this.authService.idTokenHintClientId(t),
        isTrustedOrigin: (o) => this.origins.isAllowedOrigin(o),
      },
    );
    if (!target && query.post_logout_redirect_uri) {
      this.logger.warn('Logout redirect blocked', { clientId: str(query.client_id) ?? 'none' });
    }
    return target;
  }

  /**
   * Get public client info (for consent page)
   *
   * Throttled to prevent enumeration of registered clientIds by anyone
   * who can reach the endpoint. Legitimate consent page loads it once
   * per session.
   */
  @Get('client-info')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async clientInfo(@Query('client_id') clientId: string) {
    if (!clientId) throw new BadRequestException('client_id is required');
    return await this.clientRegistry.getClientInfo(clientId);
  }

  /**
   * Create authorization code (for frontend flows)
   */
  @Post('create-code')
  @UseGuards(JwtOrSessionGuard)
  async createCode(@Req() req: Request, @Body() input: CreateCodeInput) {
    // JwtOrSessionGuard populates req.user from either the JWT principal or a
    // bare { userId } derived from the session, so we read only userId here.
    // JwtOrSessionGuard guarantees req.user carries a userId.
    const userId = (req.user as { userId: string }).userId;
    const client = await this.clientRegistry.validateClient(input.clientId);

    if (!this.clientRegistry.validateRedirectUri(client, input.redirectUri)) {
      throw new BadRequestException('Invalid redirect_uri');
    }

    if (!input.codeChallenge) {
      throw new BadRequestException('code_challenge is required (PKCE)');
    }
    // Same rule as /authorize: S256 only, refused before a code exists.
    assertS256Method(input.codeChallengeMethod);

    const grantedScope = this.oauthService.normalizeScope(input.scope || '', client);

    // Step-up: record the acr the session ACTUALLY achieved (from amr), not the
    // client-requested value — an RP requiring aal2 then rejects an id_token
    // whose acr is only aal1. When acr_values is supplied and unmet, refuse the
    // code outright so a client can't skip the /authorize step-up gate.
    const { amr, passkeyAt } = sessionAuthn(req.session);
    this.stepUp.assertSatisfied(amr, input.acrValues);

    // This path only serves requests with nothing to ask (INITE's own
    // application, scopes already approved). A consent is asked, answered and
    // recorded through the consent endpoints (oauth-consent.controller.ts),
    // never as a side effect of calling this one.
    const authorizationDetails = withWalletScopeGrant(grantedScope, input.authorizationDetails);
    await this.consent.assertNothingToAsk({ userId, clientId: input.clientId, scope: grantedScope, authorizationDetails });

    const code = await this.oauthService.createAuthorizationCode({
      userId,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      scope: grantedScope,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: input.codeChallengeMethod || 'S256',
      nonce: input.nonce,
      acrValues: this.stepUp.achievedAcr(amr) ?? input.acrValues,
      amr,
      passkeyAt,
      resource: input.resource,
      authorizationDetails: input.authorizationDetails,
      // Customer lane: the org hint the login screen carried (customer-lane.ts).
      organization: input.organization,
      customer: input.customer,
    });


    this.logger.oauth('Code created', { clientId: input.clientId, userId });
    // RFC 9207: the consent screen appends `iss` to the redirect it builds.
    return { code, iss: authorizationIssuer() };
  }

  /**
   * Whether the consent screen has anything to ask. The screen calls this
   * on load and, when the answer is no, approves by itself — sign-in paths
   * (password, passkey, wallet) all land on /consent directly.
   */
  // eslint-disable-next-line max-params -- NestJS route handler (parameters are @Body/@Req/@Res/@Param/@Query)
  @Get('consent-check')
  @UseGuards(JwtOrSessionGuard)
  async consentCheck(
    @Req() req: Request,
    @Query('client_id') clientId: string,
    @Query('scope') scope?: string,
    @Query('authorization_details') authorizationDetails?: string,
  ) {
    if (!clientId) throw new BadRequestException('client_id is required');
    const userId = (req.user as { userId: string }).userId;
    const client = await this.clientRegistry.validateClient(clientId);
    const required = await this.consent.isRequired({
      userId,
      clientId,
      scope: this.oauthService.normalizeScope(scope || '', client),
      authorizationDetails: authorizationDetails || undefined,
    });
    return { required, iss: authorizationIssuer() };
  }

  /** The applications the signed-in person has let in. */
  @Get('consents')
  @UseGuards(JwtOrSessionGuard)
  async listConsents(@Req() req: Request) {
    const userId = (req.user as { userId: string }).userId;
    // Each third-party application acts as an agent with its own DID and,
    // when granted, wallet limits — shown next to it in the account.
    const [apps, agents] = await Promise.all([this.consent.list(userId), this.agents.list(userId)]);
    const byClient = new Map(agents.map((a) => [a.clientId, a]));
    return apps.map((app) => {
      const agent = byClient.get(app.clientId);
      return agent
        ? { ...app, agent: { did: agent.did, walletGrant: agent.walletGrant, lastUsedAt: agent.lastUsedAt } }
        : app;
    });
  }

  /** Disconnect an application: forget the consent, revoke its refresh tokens. */
  @Delete('consents/:clientId')
  @UseGuards(JwtOrSessionGuard)
  async revokeConsent(@Req() req: Request, @Param('clientId') clientId: string) {
    const userId = (req.user as { userId: string }).userId;
    const result = await this.consent.revoke(userId, clientId);
    // The agent goes with it: retired, and resource servers told at once.
    await this.agents.revoke(userId, clientId);
    this.logger.oauth('Consent revoked', { clientId, userId, revokedTokens: result.revokedTokens });
    return result;
  }

  /**
   * Set session from JWT token (SSO helper)
   */
  // eslint-disable-next-line max-params -- NestJS route handler (parameters are @Body/@Req/@Res/@Param/@Query)
  @Get('session')
  async setSession(
    @Query('token') token: string,
    @Query('redirect') redirect: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!token) throw new BadRequestException('token is required');

    try {
      const payload = await this.authService.verifyToken(token);
      // A demo token never becomes a browser session here (demo-boundary.ts).
      await this.oauthService.refuseDemoSession(payload);
      const userId = typeof payload.userId === 'string' ? payload.userId : undefined;

      if (req.session) {
        req.session.userId = userId;
        this.logger.session('Set from token', { sessionId: req.session.id, userId });
      }

      if (redirect) {
        try {
          const url = new URL(redirect);
          const isAllowed = await this.origins.isAllowedOrigin(url.origin);
          if (isAllowed) return res.redirect(redirect);
        } catch { /* invalid URL, ignore redirect */ }
      }
      return res.json({ success: true, message: 'Session established' });
    } catch (error: unknown) {
      this.logger.error(
        'Token verification failed',
        error instanceof Error ? error.message : String(error),
      );
      throw new UnauthorizedException('Invalid token');
    }
  }
}
