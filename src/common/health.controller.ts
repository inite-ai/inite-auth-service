import { metadataDocumentsEnabled } from '../oauth/client-metadata-policy';
import { DPOP_SIGNING_ALGS } from '../oauth/dpop.service';
import { Controller, Get, Header, HttpStatus, HttpException, NotFoundException, Req, Res, VERSION_NEUTRAL } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { JwksService } from './jwks.service';
import { DbHealthService } from './db-health.service';
import { RedisService } from './redis.service';
import { MetricsService } from './metrics.service';
import { resolveAuthorizationDetailsTypes } from '../oauth/authorization-details.config';
import { supportedScopes } from '../oauth/oauth-scopes.registry';
import { SettingsService } from './settings/settings.service';
import { SERVICE_VERSION } from './service-version';
import { Access } from '../access/access.decorator';

@Controller({ version: VERSION_NEUTRAL })
export class HealthController {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly configService: ConfigService,
    private readonly jwksService: JwksService,
    private readonly dbHealth: DbHealthService,
    private readonly redis: RedisService,
    private readonly metrics: MetricsService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * Prometheus scrape, for the monitoring network only. Alloy scrapes the
   * container directly; anything that came through Traefik carries a
   * forwarded header (Traefik always sets X-Forwarded-For), so it is an
   * outside caller and gets a 404, as if the route did not exist. Found public
   * on auth-api.inite.ai in the family security baseline (H11, 29.10.2026).
   */
  @Access.public('monitoring network only: the handler answers 404 to anything that came through the proxy')
  @Get('metrics')
  async metricsEndpoint(@Req() req: Request, @Res() res: Response): Promise<void> {
    if (cameThroughProxy(req)) throw new NotFoundException();
    const { contentType, body } = await this.metrics.expose();
    res.setHeader('Content-Type', contentType);
    res.send(body);
  }

  @Access.public('liveness')
  @Get('health')
  health() {
    return {
      status: 'ok',
      service: 'inite-auth-service',
      timestamp: new Date().toISOString(),
      version: SERVICE_VERSION,
    };
  }

  @Access.public('readiness')
  @Get('ready')
  async ready() {
    const checks: Record<string, { ok: boolean; error?: string; latencyMs?: number }> = {};

    const start = Date.now();
    try {
      await this.dbHealth.ping();
      checks.db = { ok: true, latencyMs: Date.now() - start };
    } catch (err: unknown) {
      checks.db = { ok: false, error: err instanceof Error ? err.message : 'unknown' };
    }

    const redisStart = Date.now();
    try {
      const pong = await this.redis.ping();
      checks.redis = { ok: pong === 'PONG', latencyMs: Date.now() - redisStart };
    } catch (err: unknown) {
      checks.redis = { ok: false, error: err instanceof Error ? err.message : 'unknown' };
    }

    const allOk = Object.values(checks).every((c) => c.ok);
    const payload = {
      status: allOk ? 'ok' : 'degraded',
      checks,
      timestamp: new Date().toISOString(),
    };

    if (!allOk) {
      throw new HttpException(payload, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return payload;
  }

  /**
   * Apple App Site Association for Passkeys/WebAuthn
   * Required for Safari to show "This Device" option for platform authenticators
   */
  @Access.public('passkey association file for Apple platforms')
  @Get('.well-known/apple-app-site-association')
  @Header('Content-Type', 'application/json')
  appleAppSiteAssociation() {
    return {
      webcredentials: {
        apps: [],
      },
    };
  }

  @Access.public('the public signing keys')
  @Get('.well-known/jwks.json')
  @Header('Content-Type', 'application/json')
  jwks() {
    return this.jwksService.getJwks();
  }

  @Access.public('OIDC discovery')
  @Get('.well-known/openid-configuration')
  openidConfiguration() {
    return this.authServerMetadata(this.issuer());
  }

  /**
   * RFC 8414 — Authorization Server Metadata served at the OAuth-AS
   * well-known path. MCP clients (and other RFC 8414-only consumers)
   * look here rather than at the OIDC discovery path, so we serve the
   * identical document at both locations.
   */
  @Access.public('RFC 8414 discovery')
  @Get('.well-known/oauth-authorization-server')
  @Header('Content-Type', 'application/json')
  oauthAuthorizationServer() {
    return this.authServerMetadata(this.issuer());
  }

  /**
   * OpenID Shared Signals Framework — transmitter configuration. Receivers
   * discover how to configure a stream and how SETs are signed (our JWKS).
   */
  @Access.public('Shared Signals discovery')
  @Get('.well-known/ssf-configuration')
  @Header('Content-Type', 'application/json')
  ssfConfiguration() {
    const issuer = this.issuer();
    return {
      issuer,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      configuration_endpoint: `${issuer}/v1/ssf/streams`,
      status_endpoint: `${issuer}/v1/ssf/streams`,
      delivery_methods_supported: [
        'urn:ietf:rfc:8935', // push
        'urn:ietf:rfc:8936', // poll
      ],
    };
  }

  /**
   * RFC 9728 — Protected Resource Metadata. Tells MCP clients which
   * authorization server protects this resource and how to present
   * bearer tokens.
   */
  @Access.public('RFC 9728 discovery')
  @Get('.well-known/oauth-protected-resource')
  @Header('Content-Type', 'application/json')
  oauthProtectedResource() {
    const issuer = this.issuer();
    return {
      resource: issuer,
      authorization_servers: [issuer],
      scopes_supported: supportedScopes(),
      bearer_methods_supported: ['header'],
      // RFC 9728 §2: this resource also takes `Authorization: DPoP`.
      dpop_signing_alg_values_supported: [...DPOP_SIGNING_ALGS],
      resource_documentation: `${issuer}/docs`,
    };
  }

  private issuer(): string {
    return this.configService.get<string>(
      'OIDC_ISSUER',
      'http://localhost:3002',
    );
  }

  private authServerMetadata(issuer: string) {
    // RFC 9396: only advertise authorization_details support (and the accepted
    // types) when the feature is turned on, so discovery matches enforcement.
    const rar = this.settings.flag('RAR_ENABLED')
      ? {
          authorization_details_types_supported: resolveAuthorizationDetailsTypes(
            this.settings.raw('AUTHORIZATION_DETAILS_TYPES'),
          ),
        }
      : {};

    // RFC 8705: advertise certificate-bound tokens + the mTLS client-auth
    // methods only when enabled. mtls_endpoint_aliases points at the separate
    // mTLS host (MTLS_ISSUER) so ordinary clients keep using the primary host.
    const mtlsOn = this.settings.flag('MTLS_ENABLED');
    const mtlsAliasHost = this.settings.raw('MTLS_ISSUER');
    const mtls = mtlsOn
      ? {
          tls_client_certificate_bound_access_tokens: true,
          ...(mtlsAliasHost
            ? {
                mtls_endpoint_aliases: {
                  token_endpoint: `${mtlsAliasHost}/v1/oauth/token`,
                  pushed_authorization_request_endpoint: `${mtlsAliasHost}/v1/oauth/par`,
                  revocation_endpoint: `${mtlsAliasHost}/v1/oauth/revoke`,
                  introspection_endpoint: `${mtlsAliasHost}/v1/oauth/introspect`,
                },
              }
            : {}),
        }
      : {};
    const mtlsAuthMethods = mtlsOn
      ? ['tls_client_auth', 'self_signed_tls_client_auth']
      : [];
    return {
      issuer,
      authorization_endpoint: `${issuer}/v1/oauth/authorize`,
      token_endpoint: `${issuer}/v1/oauth/token`,
      userinfo_endpoint: `${issuer}/v1/oauth/userinfo`,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      registration_endpoint: `${issuer}/v1/oauth/register`,
      // draft-ietf-oauth-client-id-metadata-document §5: an https client_id
      // names its own metadata. Follows the runtime switch, so a client is
      // not sent to a server that would refuse it.
      client_id_metadata_document_supported: metadataDocumentsEnabled(this.settings),
      // RFC 9207: every authorization response carries `iss`.
      authorization_response_iss_parameter_supported: true,
      revocation_endpoint: `${issuer}/v1/oauth/revoke`,
      introspection_endpoint: `${issuer}/v1/oauth/introspect`,
      end_session_endpoint: `${issuer}/v1/oauth/logout`,
      pushed_authorization_request_endpoint: `${issuer}/v1/oauth/par`,
      device_authorization_endpoint: `${issuer}/v1/oauth/device_authorization`,
      // RFC 9126 §5: when set, the IdP rejects /authorize requests
      // for THIS client that don't come via /par. We don't enforce
      // globally — operators flip this per-client via an admin
      // flag when they need FAPI-grade hardening.
      require_pushed_authorization_requests: false,
      response_types_supported: ['code'],
      grant_types_supported: [
        'authorization_code',
        'refresh_token',
        'client_credentials',
        'urn:ietf:params:oauth:grant-type:device_code',
        'urn:ietf:params:oauth:grant-type:token-exchange',
      ],
      // RFC 8693 Token Exchange token types we accept/issue.
      'token-exchange': {
        subject_token_types_supported: [
          'urn:ietf:params:oauth:token-type:access_token',
          'urn:ietf:params:oauth:token-type:jwt',
        ],
      },
      // OIDC acr the step-up enforcement understands (see StepUpService).
      acr_values_supported: ['aal1', 'aal2', 'phr'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      token_endpoint_auth_methods_supported: [
        'client_secret_post',
        'private_key_jwt',
        'none',
        ...mtlsAuthMethods,
      ],
      // Asymmetric algs accepted for a private_key_jwt client assertion.
      token_endpoint_auth_signing_alg_values_supported: [
        'RS256', 'PS256', 'ES256', 'EdDSA',
      ],
      // JAR (RFC 9101) — signed request objects on /authorize + /par.
      request_parameter_supported: true,
      request_uri_parameter_supported: true,
      require_request_uri_registration: false,
      request_object_signing_alg_values_supported: [
        'RS256', 'PS256', 'ES256', 'EdDSA',
      ],
      code_challenge_methods_supported: ['S256'],
      // OIDC Discovery §3 — languages the login/consent UI can render.
      ui_locales_supported: ['en', 'ru', 'pt-BR', 'es-419'],
      scopes_supported: supportedScopes(),
      claims_supported: [
        'sub',
        'email',
        'email_verified',
        'name',
        'picture',
        'roles',
        'org',
        'org_id',
        'nonce',
        'amr',
        'acr',
        // First-party clients with the `telegram` scope only (telegram-claim.ts).
        'telegram_id',
      ],
      // Back-channel logout — RP can register backchannel_logout_uri
      // on its OAuth client; IdP fans out signed logout_tokens on
      // /oauth/logout.
      backchannel_logout_supported: true,
      backchannel_logout_session_supported: true,
      // RFC 9449 §5.1: the algorithms a DPoP proof may be signed with,
      // advertised while proofs are honoured (DPOP_ENABLED).
      ...(this.settings.flag('DPOP_ENABLED')
        ? { dpop_signing_alg_values_supported: [...DPOP_SIGNING_ALGS] }
        : {}),
      ...rar,
      ...mtls,
    };
  }
}

const FORWARDED_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded', 'cf-connecting-ip'];

/** True when a reverse proxy (Traefik, Cloudflare) handed us the request. */
export function cameThroughProxy(req: Pick<Request, 'headers'>): boolean {
  return FORWARDED_HEADERS.some((h) => req.headers[h] !== undefined);
}
