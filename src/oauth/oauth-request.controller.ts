import { requirePersonId } from '../auth/require-person';
import {
  Controller,
  Get,
  Post,
  Query,
  Body,
  Req,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { ClientAuthService } from './client-auth.service';
import { RequestObjectService } from './request-object.service';
import { JwtOrSessionGuard } from '../auth/guards/jwt-or-session.guard';
import { clientIp } from '../common/client-ip';
import { ConsentService } from './consent.service';
import { DeviceRequestGuard } from './device-request-guard.service';
import { sessionAuthn } from '../auth/session/session-authn';
import { ParService } from './par.service';
import { DeviceFlowService } from './device-flow.service';
import { AuthorizeQuery } from './dto/oauth-requests';
import { normalizeLoginHint } from './login-hint';
import { normalizeCustomerMarker, normalizeOrganizationHint } from './customer-lane';
import { Access } from '../access/access.decorator';


/**
 * RFC 8628 verification_uri: the page a person opens to type the code. That
 * is the sign-in UI's /device, not this API's /v1/oauth/device (which answers
 * JSON) — built from the request host, the device was sent to a JSON error.
 * Falls back to the request host when FRONTEND_URL is unset (single-host dev).
 */
export function deviceVerificationUri(req: Request): string {
  const frontend = (process.env.FRONTEND_URL ?? '').replace(/\/$/, '');
  if (frontend) return `${frontend}/device`;
  const proto = (req.headers['x-forwarded-proto'] as string | undefined)
    ?? req.protocol
    ?? 'https';
  return `${proto}://${req.headers.host ?? ''}/v1/oauth/device`;
}

@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthRequestController {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly clientRegistry: OAuthClientRegistryService,
    private readonly par: ParService,
    private readonly deviceFlow: DeviceFlowService,
    private readonly clientAuth: ClientAuthService,
    private readonly requestObject: RequestObjectService,
    private readonly deviceGuard: DeviceRequestGuard,
  ) {}

  /**
   * Pushed Authorization Requests (RFC 9126).
   * POST /v1/oauth/par
   *
   * Confidential authentication via client_secret_post; on success
   * returns a `request_uri` (single-use, 60 s TTL) which the client
   * hands to the user agent on /authorize.
   */
  @Access.clientAuth('RFC 9126: the client authenticates in the request')
  @Post('par')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async pushAuthorization(@Body() body: AuthorizeQuery) {
    const clientId = body.client_id;
    if (!clientId) throw new BadRequestException('client_id is required');
    // Supports client_secret_post and private_key_jwt (RFC 7523).
    await this.clientAuth.authenticate({
      body,
      audiences: this.clientAuth.parAudiences(),
    });

    // JAR (RFC 9101): a signed request object's claims take precedence over
    // the form params. Verified against the authenticated client's keys.
    const p = body.request
      ? { ...body, ...(await this.resolveRequestObject(body.request, clientId)) }
      : body;

    return {
      request_uri: (
        await this.par.push({
          clientId,
          // par.push rejects a missing redirect_uri with the same 400 whether
          // it arrives as undefined or ''; coercing keeps the type strict.
          redirectUri: p.redirect_uri ?? '',
          responseType: p.response_type,
          scope: p.scope,
          state: p.state,
          codeChallenge: p.code_challenge,
          codeChallengeMethod: p.code_challenge_method,
          nonce: p.nonce,
          acrValues: p.acr_values,
          prompt: p.prompt,
          resource: p.resource,
          authorizationDetails: p.authorization_details,
          uiLocales: p.ui_locales,
          loginHint: normalizeLoginHint(p.login_hint),
          organization: normalizeOrganizationHint(p.organization),
          customer: normalizeCustomerMarker(p.customer),
        })
      ).requestUri,
      expires_in: 60,
    };
  }

  private async resolveRequestObject(request: string, clientId: string): Promise<Partial<AuthorizeQuery>> {
    return this.requestObject.resolve({ request, clientId });
  }

  /**
   * Device Authorization Grant (RFC 8628) — step 1.
   * POST /v1/oauth/device_authorization
   *
   * The device authenticates with its client_id (public clients
   * skip client_secret per spec §3.1). We return device_code,
   * user_code, and the verification URI to display.
   */
  @Access.clientAuth('RFC 8628: the device names its client; a public client has no secret')
  @Post('device_authorization')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async deviceAuthorization(
    @Body('client_id') clientId: string,
    @Body() body: { scope?: string; resource?: string },
    @Req() req: Request,
  ) {
    if (!clientId) throw new BadRequestException('client_id is required');
    const client = await this.clientRegistry.validateClient(clientId);
    this.clientRegistry.validateGrantType(client, DeviceFlowService.GRANT_TYPE);

    // Per network, so the pool of live user codes stays small (device-request-guard.service.ts).
    const ip = clientIp(req);
    await this.deviceGuard.admitRequest(ip);
    const issued = await this.deviceFlow.issue({
      client,
      scope: body?.scope,
      resource: body?.resource,
      verificationUri: deviceVerificationUri(req),
    });
    // Shown to whoever is asked to approve: where this request came from.
    await this.deviceGuard.rememberOrigin(issued.user_code, ip);
    return issued;
  }

  /**
   * Device verification — step 2.
   * GET /v1/oauth/device?user_code=ABCD-EFGH
   *
   * The user lands here from the URL printed by the device. We
   * resolve the user_code, then bounce the browser into the
   * /authorize-style consent flow with a synthetic auth code.
   *
   * In this codebase the actual consent UI lives on the frontend;
   * this endpoint returns the resolved client + scope so the SPA
   * can render the consent screen + POST approval back.
   */
  @Access.public('RFC 8628: the user code is the proof, and guesses are capped')
  @Get('device')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async deviceVerify(@Query('user_code') userCode: string, @Req() req: Request) {
    if (!userCode) throw new BadRequestException('user_code is required');
    // RFC 8628 §5.1: the short code is only safe with a cap on guesses.
    const ip = clientIp(req);
    await this.deviceGuard.assertMayTry(ip);
    const row = await this.deviceFlow.findByUserCode(userCode);
    if (!row) {
      await this.deviceGuard.noteMiss(ip);
      throw new BadRequestException('Invalid or expired user_code');
    }
    const client = await this.clientRegistry.validateClient(row.clientId).catch(() => null);
    return {
      user_code: row.userCode,
      client_id: row.clientId,
      client_name: client?.name ?? null,
      // Anything this deployment did not register as its own is shown as unverified.
      client_verified: !!client && ConsentService.isFirstParty(client),
      // Where the device request was started, for the person to compare with their own device.
      requested_from: await this.deviceGuard.originOf(row.userCode),
      resource: row.resource ?? null,
      scope: row.scope ?? null,
      status: row.status,
      expires_at: row.expiresAt,
    };
  }

  /**
   * Device verification — approval step.
   * POST /v1/oauth/device/approve  body: { user_code, decision }
   *
   * Requires an authenticated browser session. decision = 'approve'
   * flips the device row to approved, attaching the user; 'deny'
   * marks denied so the device's next poll returns access_denied.
   */
  @Access.session()
  @Post('device/approve')
  @UseGuards(JwtOrSessionGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async deviceApprove(
    @Body() body: { user_code: string; decision: 'approve' | 'deny' },
    @Req() req: Request,
  ) {
    if (!body?.user_code) throw new BadRequestException('user_code is required');
    const ip = clientIp(req);
    await this.deviceGuard.assertMayTry(ip);
    if (!(await this.deviceFlow.findByUserCode(body.user_code))) {
      await this.deviceGuard.noteMiss(ip);
      throw new BadRequestException('Invalid or expired user_code');
    }
    if (body.decision === 'deny') {
      await this.deviceFlow.deny(body.user_code);
      return { status: 'denied' };
    }
    // JwtOrSessionGuard sets req.user from either the JWT principal or a bare
    // { userId } derived from the session; we read only userId here.
    const updated = await this.deviceFlow.approve({
      userCode: body.user_code,
      // JwtOrSessionGuard guarantees req.user carries a userId.
      userId: requirePersonId(req.user),
      // The approving session's passkey ceremony (or the one the approving
      // token states): the device's tokens get no more than it (issue #363).
      passkeyAt:
        sessionAuthn(req.session).passkeyAt ?? (req.user as { passkeyAt?: Date | null }).passkeyAt,
    });
    return { status: updated.status };
  }
}
