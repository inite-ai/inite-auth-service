import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Body,
  Req,
  UseGuards,
  UseInterceptors,
  BadRequestException,
  Optional,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { Request } from "express";
import { OAuthClient } from "@prisma/client";
import { TokenEndpointThrottlerGuard } from "./token-throttler.guard";
import { OAuthClientRegistryService } from "./oauth-client-registry.service";
import { ClientAuthService } from "./client-auth.service";
import { DeviceFlowService } from "./device-flow.service";
import { OAuthAuditService } from "../audit/oauth-audit.service";
import { MetricsService } from "../common/metrics.service";
import { LoggerService } from "../common/logger.service";
import { TokenRequestBody } from "./dto/oauth-requests";
import { TokenGrantService } from "./token-grant.service";
import { AuditCtx, clientContext, TOKEN_EXCHANGE_GRANT } from "./token-support";
import { DemoGrantThrottlerGuard } from "./demo-grant-throttler.guard";
import { DemoGrantService } from "./demo-grant.service";
import { demoInvalidGrant, isDemoGrantRequest } from "./demo-grant";
import { tokenErrors } from "./oauth-error.interceptor";
import { Access } from '../access/access.decorator';
import { recordTokenRefusal } from '../security-events/token-refusal';
import { markRefusalDescribed } from '../security-events/http-refusal';

/**
 * OAuth 2.0 token endpoint. Thin HTTP dispatch: authenticate the client,
 * assert the grant is allowed, then delegate to TokenGrantService. Shares the
 * /v1/oauth route prefix with OAuthController.
 */
@ApiTags("oauth")
@Controller({ path: "oauth", version: "1" })
export class TokenController {
  private readonly logger = new LoggerService();

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly clientRegistry: OAuthClientRegistryService,
    private readonly audit: OAuthAuditService,
    private readonly metrics: MetricsService,
    private readonly grants: TokenGrantService,
    private readonly clientAuth: ClientAuthService,
    // Optional: unit fixtures build the controller with five arguments; a
    // controller without it refuses the demo grant like any other.
    @Optional() private readonly demoGrant?: DemoGrantService,
  ) {
    this.logger.setContext("TokenController");
  }

  /**
   * Token endpoint
   * POST /oauth/token
   */
  @Access.clientAuth('RFC 6749 token endpoint: each grant authenticates its client')
  @Post('token')
  // RFC 6749 §5.1. A 201 makes strict clients discard the rotated token pair.
  @HttpCode(HttpStatus.OK)
  @UseGuards(TokenEndpointThrottlerGuard, DemoGrantThrottlerGuard)
  // Every error leaves in RFC 6749 §5.2 shape. No Idempotency-Key replay
  // here: a stored token response answered before the client was
  // authenticated; a retried refresh is covered by REFRESH_REUSE_GRACE.
  @UseInterceptors(tokenErrors)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async token(@Body() body: TokenRequestBody, @Req() req: Request) {
    const grantType = body.grant_type;
    const ctx = clientContext(req);

    // Latency timer scoped to grant_type; endTimer runs on every
    // return/throw via finally so the histogram never loses samples.
    const endTimer = this.metrics.tokenLatency.startTimer({
      grant_type: grantType || 'unknown',
    });

    try {
      if (!grantType) {
        this.metrics.tokenFailures.inc({ grant_type: 'unknown', reason: 'missing_grant' });
        throw new BadRequestException('grant_type is required');
      }

      const client = await this.authenticateTokenClient({ body, ctx, grantType, req });
      // The demo grant is decided by DemoGrantService alone (flag, first-party
      // confidential client, demo persona), not by the client's allowedGrants:
      // product clients hold no token-exchange grant, and must not get the
      // agent exchange just to offer a demo.
      if (isDemoGrantRequest(body)) {
        if (!this.demoGrant) throw demoInvalidGrant();
        return await this.demoGrant.issue({ body, client, ctx });
      }
      await this.assertGrantAllowed(client, grantType, ctx);

      switch (grantType) {
        case 'authorization_code':
          return await this.userGrant({ grant: grantType, client, req }, () =>
            this.grants.grantAuthorizationCode({ req, body, client, ctx }),
          );
        case 'refresh_token':
          return await this.userGrant({ grant: grantType, client, req }, () =>
            this.grants.grantRefreshToken({ req, body, client, ctx }),
          );
        case DeviceFlowService.GRANT_TYPE:
          return await this.userGrant({ grant: 'device_code', client, req }, () =>
            this.grants.grantDeviceCode({ req, body, client, ctx }),
          );
        case 'client_credentials':
          return await this.grants.grantClientCredentials({ req, body, client, ctx });
        case TOKEN_EXCHANGE_GRANT:
          return await this.grants.grantTokenExchange(body, client, ctx);
        default:
          throw new BadRequestException('Unsupported grant_type');
      }
    } finally {
      endTimer();
    }
  }


  /**
   * A grant a person stands behind. Its refusal is one `token.refused`
   * event with the reason the server knows, the client and, once known, the
   * account (security-events/token-refusal.ts); the answer is not touched.
   */
  private async userGrant<T>(
    asked: { grant: string; client: OAuthClient; req: Request },
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (e: unknown) {
      const refused = { grant: asked.grant, clientId: asked.client.clientId };
      const reason = recordTokenRefusal(e, refused);
      if (reason) {
        this.metrics.tokenFailures.inc({ grant_type: asked.grant, reason });
        // Not also a `policy.refused` from the exception filter.
        markRefusalDescribed(asked.req);
      }
      throw e;
    }
  }

  /**
   * Authenticate the calling client. Audit-logs a credential failure even
   * when the client is unknown (IP/UA still tells the operator who's probing).
   */
  private async authenticateTokenClient(params: {
    body: TokenRequestBody;
    ctx: AuditCtx;
    grantType: string;
    req: Request;
  }): Promise<OAuthClient> {
    const { body, ctx, grantType, req } = params;
    try {
      // Dispatches to private_key_jwt (RFC 7523) when a client_assertion is
      // present, mTLS (RFC 8705) when a forwarded client cert is present, else
      // the shared-secret path.
      return await this.clientAuth.authenticate({
        body,
        audiences: this.clientAuth.tokenAudiences(),
        req,
      });
    } catch (e: unknown) {
      this.metrics.tokenFailures.inc({ grant_type: grantType, reason: 'invalid_credentials' });
      await this.audit.record({
        event: 'token.failed.invalid_credentials',
        clientId: body.client_id ?? null,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        success: false,
        errorMessage: e instanceof Error ? e.message : 'unknown',
        metadata: { grantType },
      });
      throw e;
    }
  }

  private async assertGrantAllowed(
    client: OAuthClient,
    grantType: string,
    ctx: AuditCtx,
  ): Promise<void> {
    try {
      this.clientRegistry.validateGrantType(client, grantType);
    } catch (e: unknown) {
      this.metrics.tokenFailures.inc({ grant_type: grantType, reason: 'unsupported_grant' });
      await this.audit.record({
        event: 'token.failed.unsupported_grant',
        clientId: client.clientId,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        success: false,
        errorMessage: e instanceof Error ? e.message : 'unknown',
        metadata: { grantType },
      });
      throw e;
    }
  }
}
