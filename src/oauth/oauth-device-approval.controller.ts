import { BadRequestException, Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Access } from '../access/access.decorator';
import { JwtOrSessionGuard } from '../auth/guards/jwt-or-session.guard';
import { sessionAuthn } from '../auth/session/session-authn';
import { clientIp } from '../common/client-ip';
import { browserSessionHolder } from './browser-session-holder';
import { ConsentService } from './consent.service';
import { DEVICE_TICKET_TTL_SECONDS, DeviceApprovalTicketService } from './device-approval-ticket.service';
import { DeviceFlowService } from './device-flow.service';
import { DeviceRequestGuard } from './device-request-guard.service';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { refusal } from '../common/problem/refusal';

/**
 * Device verification by the person (RFC 8628 §3.3), in two steps like the
 * consent screen (oauth-consent.controller.ts).
 *
 * `POST device/request` is what the device page calls with the code the
 * person typed. The server answers with what to show (the application, the
 * scopes, the code itself, where the request came from) and a single-use
 * ticket bound to the browser session. `POST device/approve` takes the
 * ticket and the answer. Both need the browser session: an approval is an
 * answer to a question this server put to that browser, so a bearer token on
 * its own approves nothing.
 */
@ApiTags('oauth')
@Access.session()
@Controller({ path: 'oauth/device', version: '1' })
@UseGuards(JwtOrSessionGuard)
export class OAuthDeviceApprovalController {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly deviceFlow: DeviceFlowService,
    private readonly deviceGuard: DeviceRequestGuard,
    private readonly tickets: DeviceApprovalTicketService,
    private readonly clientRegistry: OAuthClientRegistryService,
  ) {}

  @Post('request')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async request(@Req() req: Request, @Body() body: { user_code?: string }) {
    const holder = browserSessionHolder(req);
    if (typeof body?.user_code !== 'string' || !body.user_code) {
      throw refusal(new BadRequestException('user_code is required'), 'validation_failed');
    }
    // RFC 8628 §5.1: the short code is only safe with a cap on guesses.
    const ip = clientIp(req);
    await this.deviceGuard.assertMayTry(ip);
    const row = await this.deviceFlow.findByUserCode(body.user_code);
    if (!row || row.status !== 'pending') {
      if (!row) await this.deviceGuard.noteMiss(ip);
      throw refusal(new BadRequestException('Invalid or expired user_code'), 'invalid_code');
    }
    const client = await this.clientRegistry.validateClient(row.clientId).catch(() => null);
    return {
      ticket: await this.tickets.issue(holder, row.userCode),
      expires_in: DEVICE_TICKET_TTL_SECONDS,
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
   * body: { ticket, decision }. 'approve' flips the device row the ticket
   * was issued for to approved, attaching the person; 'deny' marks it denied
   * so the device's next poll returns access_denied.
   */
  @Post('approve')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async approve(@Req() req: Request, @Body() body: { ticket?: string; decision?: string }) {
    const holder = browserSessionHolder(req);
    if (body?.decision !== 'approve' && body?.decision !== 'deny') {
      throw refusal(new BadRequestException('decision must be approve or deny'), 'validation_failed');
    }
    const userCode = await this.tickets.consume(body.ticket, holder);
    if (body.decision === 'deny') {
      await this.deviceFlow.deny(userCode);
      return { status: 'denied' };
    }
    const updated = await this.deviceFlow.approve({
      userCode,
      userId: holder.userId,
      // The approving session's passkey ceremony: the device's tokens get no
      // more than it (issue #363).
      passkeyAt: sessionAuthn(req.session).passkeyAt,
      // The `auth_time` of the device's ID token: when this session signed in.
      authAt: req.session?.authAt,
    });
    return { status: updated.status };
  }
}
