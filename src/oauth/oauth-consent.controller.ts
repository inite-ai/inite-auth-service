import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { JwtOrSessionGuard } from '../auth/guards/jwt-or-session.guard';
import { sessionAuthn } from '../auth/session/session-authn';
import { LoggerService } from '../common/logger.service';
import { authorizationIssuer } from './authorize-redirect';
import { checkAuthorizationRequest } from './authorization-request';
import { browserSessionHolder } from './browser-session-holder';
import { displayUriOrNull, redirectHostOf } from './client-uri-policy';
import { ConsentService } from './consent.service';
import { metadataDocumentHost } from './client-id-url';
import { onlyLoopbackRedirects } from './redirect-hosts';
import { CONSENT_TICKET_TTL_SECONDS, ConsentTicketRequest, ConsentTicketService } from './consent-ticket.service';
import { ConsentDecisionInput } from './dto/consent-decision.input';
import { CreateCodeInput } from './dto/create-code.input';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { OAuthService } from './oauth.service';
import { StepUpService } from './step-up.service';
import { Access } from '../access/access.decorator';
import { emitSecurityEvent } from '../security-events/emit';
import { AuthFreshnessService, staleAuthentication } from './auth-freshness.service';
import { maxAgeSeconds } from './max-age';

/** RFC 6749 §4.1.2 answers, built here so the page never assembles a redirect itself. */
function answerUrl(redirectUri: string, params: Record<string, string | undefined>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value) url.searchParams.set(key, value);
  }
  // RFC 9207: names who answered.
  url.searchParams.set('iss', authorizationIssuer());
  return url.toString();
}

/**
 * The consent decision, made by the server.
 *
 * `POST consent/request` is what the consent screen calls with the request
 * it was opened for. The server validates it exactly as GET /authorize does,
 * decides whether there is anything to ask, and answers either with the
 * finished redirect (nothing to ask) or with what to show and a single-use
 * ticket. `POST consent/decision` takes the ticket and the person's answer
 * and returns the redirect. The page renders server data and navigates to a
 * server-built URL of a registered redirect URI; it decides nothing.
 */
@ApiTags('oauth')
@Access.session()
@Controller({ path: 'oauth/consent', version: '1' })
@UseGuards(JwtOrSessionGuard)
export class OAuthConsentController {
  private readonly logger = new LoggerService();

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly oauthService: OAuthService,
    private readonly clientRegistry: OAuthClientRegistryService,
    private readonly consent: ConsentService,
    private readonly tickets: ConsentTicketService,
    private readonly stepUp: StepUpService,
    private readonly freshness: AuthFreshnessService,
  ) {
    this.logger.setContext('OAuthConsentController');
  }

  @Post('request')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async request(@Req() req: Request, @Body() input: CreateCodeInput) {
    const holder = browserSessionHolder(req);
    const p = { ...input };
    const { client, grantedScope } = await checkAuthorizationRequest(
      { clientRegistry: this.clientRegistry, oauthService: this.oauthService },
      p,
    );
    // The session must already be strong enough (a wallet grant asks for a
    // passkey): refused before a screen is shown, the page then restarts at
    // /authorize, which runs the step-up.
    const { amr } = sessionAuthn(req.session);
    this.stepUp.assertSatisfied(amr, p.acrValues);
    // And recent enough (OIDC prompt=login / max_age): what GET /authorize
    // was asked for this PKCE challenge holds here whatever the page sends,
    // and a max_age the page does send is kept from now on. Refused the same
    // way, so the page restarts at /authorize, which shows the sign-in.
    const maxAge = maxAgeSeconds(p.maxAge);
    const fresh = await this.freshness.demand(
      { clientId: client.clientId, codeChallenge: p.codeChallenge, maxAge },
      req.session?.authAt,
    );
    if (!fresh) throw staleAuthentication();

    const ticketRequest: ConsentTicketRequest = {
      clientId: client.clientId,
      redirectUri: p.redirectUri,
      scope: grantedScope,
      state: p.state,
      codeChallenge: p.codeChallenge!,
      codeChallengeMethod: p.codeChallengeMethod || 'S256',
      nonce: p.nonce,
      acrValues: p.acrValues,
      resource: p.resource,
      authorizationDetails: p.authorizationDetails,
      organization: p.organization,
      customer: p.customer,
      maxAge,
    };
    const pending = await this.consent.pending({
      userId: holder.userId,
      clientId: client.clientId,
      scope: grantedScope,
      authorizationDetails: p.authorizationDetails,
      resource: p.resource,
    });
    if (!pending.required) {
      // INITE's own application, or scopes this person already approved.
      return { required: false, redirect_to: await this.codeRedirect(req, holder.userId, ticketRequest) };
    }
    // Anything this deployment did not register as its own is shown as unverified.
    const verified = ConsentService.isFirstParty(client);
    return {
      required: true,
      ticket: await this.tickets.issue(holder, ticketRequest),
      expires_in: CONSENT_TICKET_TTL_SECONDS,
      client: {
        clientId: client.clientId,
        name: client.name,
        // No image a stranger chose: the browser would fetch it from their
        // host before the person has answered, and it can be any brand's.
        logoUrl: verified ? displayUriOrNull(client.logoUrl) : null,
        privacyPolicyUrl: displayUriOrNull(client.privacyPolicyUrl),
        termsOfServiceUrl: displayUriOrNull(client.termsOfServiceUrl),
        verified,
        // A client that named itself by URL: the host that URL is on.
        host: metadataDocumentHost(client.clientId),
      },
      redirect_host: redirectHostOf(p.redirectUri),
      // Every redirect of an unverified client is a loopback address: said on the screen.
      loopback_only: !verified && onlyLoopbackRedirects(client.redirectUris),
      resource: p.resource ?? null,
      scope: grantedScope,
      // A later request for more (step-up): what is asked now, and what an
      // earlier approval of this application already covers.
      new_scope: pending.newScopes.join(' '),
      approved_scope: pending.approvedScopes.join(' '),
      authorization_details: p.authorizationDetails ?? null,
      iss: authorizationIssuer(),
    };
  }

  @Post('decision')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async decision(@Req() req: Request, @Body() input: ConsentDecisionInput) {
    const holder = browserSessionHolder(req);
    const request = await this.tickets.consume(input.ticket, holder);
    if (input.decision === 'deny') {
      this.logger.oauth('Consent denied', { clientId: request.clientId, userId: holder.userId });
      this.consentEvent('consent.refused', holder.userId, request);
      return {
        redirect_to: answerUrl(request.redirectUri, {
          error: 'access_denied',
          error_description: 'User denied the request',
          state: request.state,
        }),
      };
    }
    const redirectTo = await this.codeRedirect(req, holder.userId, request);
    // Recorded here and nowhere else: an explicit answer to a question this
    // server asked this session.
    await this.consent.record({
      userId: holder.userId,
      clientId: request.clientId,
      scope: request.scope,
      resource: request.resource,
    });
    this.logger.oauth('Consent approved', { clientId: request.clientId, userId: holder.userId });
    this.consentEvent('consent.granted', holder.userId, request);
    return { redirect_to: redirectTo };
  }

  private consentEvent(
    event: 'consent.granted' | 'consent.refused',
    userId: string,
    request: ConsentTicketRequest,
  ): void {
    emitSecurityEvent({
      event,
      subjectUserId: userId,
      actor: { kind: 'person', userId },
      clientId: request.clientId,
      audience: request.resource ?? null,
      details: { scopes: ConsentService.scopesOf(request.scope) },
    });
  }

  /** The single code valve (wallet passkey, demo and verified-e-mail rules live there). */
  private async codeRedirect(req: Request, userId: string, r: ConsentTicketRequest): Promise<string> {
    const { amr, passkeyAt } = sessionAuthn(req.session);
    this.stepUp.assertSatisfied(amr, r.acrValues);
    const code = await this.oauthService.createAuthorizationCode({
      userId,
      clientId: r.clientId,
      redirectUri: r.redirectUri,
      scope: r.scope,
      codeChallenge: r.codeChallenge,
      codeChallengeMethod: r.codeChallengeMethod,
      nonce: r.nonce,
      acrValues: this.stepUp.achievedAcr(amr) ?? r.acrValues,
      amr,
      passkeyAt,
      // The ID token's auth_time; the valve refuses a session that is older
      // than the request for this challenge allows, at the decision too.
      authAt: req.session?.authAt,
      maxAge: r.maxAge,
      resource: r.resource,
      authorizationDetails: r.authorizationDetails,
      organization: r.organization,
      customer: r.customer,
    });
    return answerUrl(r.redirectUri, { code, state: r.state });
  }
}
