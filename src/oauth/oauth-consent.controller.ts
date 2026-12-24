import { Body, Controller, HttpCode, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { JwtOrSessionGuard } from '../auth/guards/jwt-or-session.guard';
import { sessionAuthn } from '../auth/session/session-authn';
import { LoggerService } from '../common/logger.service';
import { authorizationIssuer } from './authorize-redirect';
import { checkAuthorizationRequest } from './authorization-request';
import { displayUriOrNull, redirectHostOf } from './client-uri-policy';
import { ConsentService } from './consent.service';
import { CONSENT_TICKET_TTL_SECONDS, ConsentTicketRequest, ConsentTicketService, TicketHolder } from './consent-ticket.service';
import { ConsentDecisionInput } from './dto/consent-decision.input';
import { CreateCodeInput } from './dto/create-code.input';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { OAuthService } from './oauth.service';
import { StepUpService } from './step-up.service';
import { Access } from '../access/access.decorator';
import { emitSecurityEvent } from '../security-events/emit';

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
  ) {
    this.logger.setContext('OAuthConsentController');
  }

  @Post('request')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async request(@Req() req: Request, @Body() input: CreateCodeInput) {
    const holder = this.holder(req);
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
    };
    const pending = await this.consent.pending({
      userId: holder.userId,
      clientId: client.clientId,
      scope: grantedScope,
      authorizationDetails: p.authorizationDetails,
    });
    if (!pending.required) {
      // INITE's own application, or scopes this person already approved.
      return { required: false, redirect_to: await this.codeRedirect(req, holder.userId, ticketRequest) };
    }
    return {
      required: true,
      ticket: await this.tickets.issue(holder, ticketRequest),
      expires_in: CONSENT_TICKET_TTL_SECONDS,
      client: {
        clientId: client.clientId,
        name: client.name,
        logoUrl: displayUriOrNull(client.logoUrl),
        privacyPolicyUrl: displayUriOrNull(client.privacyPolicyUrl),
        termsOfServiceUrl: displayUriOrNull(client.termsOfServiceUrl),
        // Anything this deployment did not register as its own is shown as unverified.
        verified: ConsentService.isFirstParty(client),
      },
      redirect_host: redirectHostOf(p.redirectUri),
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
    const holder = this.holder(req);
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
    await this.consent.record(holder.userId, request.clientId, request.scope);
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

  /**
   * Who is answering: the browser session, and only it. A bearer token alone
   * cannot hold a ticket, and a token for another account than the session's
   * is refused, so a consent is always tied to the browser that showed it.
   */
  private holder(req: Request): TicketHolder {
    const userId = (req.user as { userId?: string } | undefined)?.userId;
    const sessionUserId = req.session?.userId;
    if (!userId || !sessionUserId || sessionUserId !== userId || !req.sessionID) {
      throw new UnauthorizedException({
        error: 'login_required',
        error_description: 'Sign in again to continue',
      });
    }
    return { sessionId: req.sessionID, userId };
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
      resource: r.resource,
      authorizationDetails: r.authorizationDetails,
      organization: r.organization,
      customer: r.customer,
    });
    return answerUrl(r.redirectUri, { code, state: r.state });
  }
}
