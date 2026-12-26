import { Controller, Get, Query, Res, Req, UseInterceptors } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Response, Request } from 'express';
import { OAuthService } from './oauth.service';
import { AuthorizeRequestResolver } from './authorize-request-resolver.service';
import { LoggerService } from '../common/logger.service';
import { AuthorizeQuery, ResolvedAuthorizeParams } from './dto/oauth-requests';
import { StepUpService } from './step-up.service';
import { sessionAuthn } from '../auth/session/session-authn';
import { ConsentService } from './consent.service';
import { AccountChoice, accountChoiceFor, promptAfterLogin } from './account-choice';
import { AuthFreshnessService, type FreshnessRequest } from './auth-freshness.service';
import { maxAgeSeconds } from './max-age';
import { authorizationIssuer, buildClientRedirect } from './authorize-redirect';
import { type LaneOrg } from './customer-lane';
import { authorizeErrors } from './authorize-error.interceptor';
import { Access } from '../access/access.decorator';

@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthController {
  private readonly logger = new LoggerService();

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly oauthService: OAuthService,
    private readonly authorizeRequest: AuthorizeRequestResolver,
    private readonly stepUp: StepUpService,
    private readonly consent: ConsentService,
    private readonly freshness: AuthFreshnessService,
  ) {
    this.logger.setContext('OAuthController');
  }

  /**
   * Authorization endpoint
   * GET /oauth/authorize
   *
   * Throttled per-IP. 20/min is generous for legitimate users (a fresh
   * load + a retry handles the typical OAuth dance) but cuts off the
   * "spray client_ids to enumerate which exist" failure mode where an
   * attacker probes for valid client registrations.
   */
  @Access.public('RFC 6749 authorization endpoint: a browser with no session is sent to sign in')
  @Get('authorize')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @UseInterceptors(authorizeErrors)
  async authorize(@Query() query: AuthorizeQuery, @Req() req: Request, @Res() res: Response) {
    const { p, grantedScope, laneOrg } = await this.authorizeRequest.validateAuthorize(query);

    const userId = req.session?.userId;
    this.logger.oauth('Authorize request', {
      clientId: p.clientId,
      hasSession: !!req.session,
      userId: userId || 'none',
      prompt: p.prompt,
    });

    if (await this.needsPasswordlessCustomer(req, laneOrg)) {
      return p.prompt === 'none'
        ? this.redirectWithError(res, p, ['login_required', 'Customers sign in passwordless'])
        : this.redirectToLogin(res, req, { params: p, stepUp: true });
    }
    if (p.prompt === 'none') {
      return this.handleSilentSso(res, req, { params: p, grantedScope, userId });
    }
    // OIDC prompt=login / max_age: what the request demands is kept by the
    // server from this moment, session or none, so the request resumed after
    // the sign-in is held to it on every path (auth-freshness.service.ts).
    const fresh = await this.freshness.demand(freshnessOf(p), req.session?.authAt);
    if (!userId) {
      return this.redirectToLogin(res, req, { params: p });
    }

    // A session, but maybe the wrong account for this request, one too old
    // or one too weak for it: back to the login screen with the question to put.
    const interruption = await this.loginInterruption(p, req, { userId, fresh });
    if (interruption) {
      return this.redirectToLogin(res, req, { params: p, ...interruption });
    }

    // Nothing to ask: INITE's own application, or scopes the person already
    // approved. Hand the code straight back instead of showing the screen.
    const mustAsk = await this.consent.isRequired({
      userId,
      clientId: p.clientId,
      scope: grantedScope,
      authorizationDetails: p.authorizationDetails,
      resource: p.resource,
    });
    if (!mustAsk) {
      this.logger.oauth('Consent not needed — issuing code', { clientId: p.clientId, userId });
      return this.issueCode(res, req, { params: p, grantedScope, userId });
    }

    this.logger.oauth('Redirecting to consent', { clientId: p.clientId, userId });
    return res.redirect(buildClientRedirect(req, '/consent', { params: p }));
  }

  private async handleSilentSso(
    res: Response,
    req: Request,
    ctx: {
      params: ResolvedAuthorizeParams;
      grantedScope: string;
      userId?: string;
    },
  ) {
    const { params: p, grantedScope, userId } = ctx;
    if (!userId) {
      return this.redirectWithError(res, p, ['login_required', 'User is not authenticated']);
    }

    // The hint names another account than the session's: OIDC core 3.1.2.6
    // has an error for exactly this, rather than answering as the wrong one.
    if (await this.accountChoice({ ...p, prompt: undefined }, userId)) {
      return this.redirectWithError(res, p, [
        'account_selection_required',
        'The signed-in account is not the one requested',
      ]);
    }

    // OIDC Core §3.1.2.1 max_age: a session authenticated too long ago cannot
    // be renewed without showing a screen. Read only: nothing is kept for a
    // request that cannot be resumed.
    if (!(await this.freshness.isFresh(freshnessOf(p), req.session?.authAt))) {
      return this.redirectWithError(res, p, [
        'login_required',
        'The sign-in is older than the request allows',
      ]);
    }

    const amr: string[] = req.session?.amr ?? [];

    // Step-up under prompt=none can't show UI, so we can't raise assurance
    // silently — return interaction_required per OIDC so the RP retries
    // interactively with the same acr_values.
    if (!this.stepUp.isSatisfied(amr, p.acrValues)) {
      return this.redirectWithError(res, p, [
        'interaction_required',
        'Requested acr_values cannot be satisfied without interaction',
      ]);
    }

    // prompt=none cannot show the consent screen. OIDC core 3.1.2.6: answer
    // consent_required rather than mint a code nobody agreed to — it used to
    // hand one to any client for anyone with a session.
    const mustAsk = await this.consent.isRequired({
      userId,
      clientId: p.clientId,
      scope: grantedScope,
      authorizationDetails: p.authorizationDetails,
      resource: p.resource,
    });
    if (mustAsk) {
      return this.redirectWithError(res, p, [
        'consent_required',
        'The user has not consented to this client',
      ]);
    }

    this.logger.oauth('Silent SSO success', { clientId: p.clientId, userId });
    return this.issueCode(res, req, { params: p, grantedScope, userId });
  }

  /**
   * Why a request that has a session must still go through the login screen.
   *
   * Freshness first: an RP that asked to re-authenticate (prompt=login) or
   * for a recent sign-in (max_age) and a session that is not one gets the
   * sign-in screen. Then the account: a session that is not the account this
   * request is for (an invite sent to another address), or an RP that asked
   * to pick an account, gets "who are you" rather than an answer as whoever
   * is signed in. Then step-up (RFC 9470 / OIDC acr_values): an assurance
   * level the session doesn't meet bounces back for a stronger factor; the
   * step_up hint stops the SPA from silently re-using the too-weak session.
   */
  private async loginInterruption(
    p: ResolvedAuthorizeParams,
    req: Request,
    who: { userId: string; fresh: boolean },
  ): Promise<{ accountChoice: AccountChoice } | { stepUp: true } | null> {
    const { userId } = who;
    if (!who.fresh) {
      this.logger.oauth('Sign-in required: session older than the request allows', {
        clientId: p.clientId,
        userId,
      });
      return { accountChoice: 'login' };
    }
    const accountChoice = await this.accountChoice(p, userId);
    if (accountChoice) {
      this.logger.oauth('Account choice required', { clientId: p.clientId, userId, accountChoice });
      return { accountChoice };
    }
    if (!this.stepUp.isSatisfied(req.session?.amr ?? [], p.acrValues)) {
      this.logger.oauth('Step-up required: session AAL below requested acr', {
        clientId: p.clientId,
        userId,
        requested: p.acrValues,
      });
      return { stepUp: true };
    }
    return null;
  }

  /** See account-choice.ts. The email lookup only happens when there is a hint. */
  private async accountChoice(
    p: ResolvedAuthorizeParams,
    userId: string,
  ): Promise<AccountChoice | null> {
    const sessionEmail = p.loginHint
      ? ((await this.oauthService.findUserById(userId))?.email ?? null)
      : null;
    // prompt=login is answered by the freshness check: here the sign-in it
    // asked for has happened, and asking again would never end.
    return accountChoiceFor({
      prompt: promptAfterLogin(p.prompt),
      loginHint: p.loginHint,
      sessionEmail,
    });
  }

  /**
   * Customer lane (customer-lane.ts rule 4): a would-be customer whose session
   * used a password signs in again, passwordless; under prompt=none, cannot.
   */
  private async needsPasswordlessCustomer(req: Request, laneOrg: LaneOrg | null): Promise<boolean> {
    const userId = req.session?.userId;
    if (!userId) return false;
    return this.oauthService.customerLaneNeedsPasswordless(laneOrg, { userId, amr: req.session?.amr ?? [] });
  }

  /** OIDC core 3.1.2.6: an authorization error goes back to the RP, with its state. */
  private redirectWithError(
    res: Response,
    p: ResolvedAuthorizeParams,
    [error, description]: [string, string],
  ) {
    const errorUrl = new URL(p.redirectUri);
    errorUrl.searchParams.set('error', error);
    errorUrl.searchParams.set('error_description', description);
    if (p.state) errorUrl.searchParams.set('state', p.state);
    errorUrl.searchParams.set('iss', authorizationIssuer());
    return res.redirect(errorUrl.toString());
  }

  /** Mint a code for a request that needs no further interaction and send it back. */
  private async issueCode(
    res: Response,
    req: Request,
    ctx: { params: ResolvedAuthorizeParams; grantedScope: string; userId: string },
  ) {
    const { params: p, grantedScope, userId } = ctx;
    const { amr, passkeyAt } = sessionAuthn(req.session);
    const code = await this.oauthService.createAuthorizationCode({
      userId,
      clientId: p.clientId,
      redirectUri: p.redirectUri,
      scope: grantedScope,
      codeChallenge: p.codeChallenge!,
      codeChallengeMethod: p.codeChallengeMethod || 'S256',
      nonce: p.nonce!,
      // Persist the acr actually achieved (so the id_token reflects reality),
      // falling back to the requested value when we have no amr to derive it.
      acrValues: this.stepUp.achievedAcr(amr) ?? p.acrValues ?? undefined,
      amr,
      passkeyAt,
      // The ID token's auth_time, and what the code valve compares with the
      // request's max_age / prompt=login once more.
      authAt: req.session?.authAt,
      maxAge: maxAgeSeconds(p.maxAge),
      resource: p.resource,
      authorizationDetails: p.authorizationDetails,
      organization: p.organization,
      customer: p.customer,
    });

    const successUrl = new URL(p.redirectUri);
    successUrl.searchParams.set('code', code);
    if (p.state) successUrl.searchParams.set('state', p.state);
    // RFC 9207: names who answered, so a client talking to several servers cannot be mixed up.
    successUrl.searchParams.set('iss', authorizationIssuer());
    return res.redirect(successUrl.toString());
  }

  private redirectToLogin(
    res: Response,
    req: Request,
    ctx: { params: ResolvedAuthorizeParams; stepUp?: boolean; accountChoice?: AccountChoice },
  ) {
    const p = ctx.params;
    // The continuation travels in the /login URL built below and nowhere
    // else. Nothing is written to the session here: a write would store a
    // session for every caller who is not signed in.
    this.logger.oauth('Redirecting to login', {
      clientId: p.clientId,
      stepUp: !!ctx.stepUp,
    });
    return res.redirect(
      buildClientRedirect(req, '/login', {
        params: p,
        stepUp: ctx.stepUp,
        accountChoice: ctx.accountChoice,
      }),
    );
  }
}

/** What a request says about how recent the sign-in must be (auth-freshness.service.ts). */
function freshnessOf(p: ResolvedAuthorizeParams): FreshnessRequest {
  return {
    clientId: p.clientId,
    codeChallenge: p.codeChallenge,
    prompt: p.prompt,
    maxAge: maxAgeSeconds(p.maxAge),
  };
}
