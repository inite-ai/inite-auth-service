import { machineGrantableScopes } from './operator-client';
import { CLIENT_TOKEN_USE } from '../auth/token-use';
import { Injectable, BadRequestException, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { OAuthClient } from '@prisma/client';
import { TokenExchangeInput } from './dto/token-exchange.input';
import { JwksService } from '../common/jwks.service';
import { SettingsService } from '../common/settings/settings.service';
import { MCP_AUTHORIZATION_DETAILS_TYPE } from './authorization-details.config';
import { sanitizeCustomClaims } from './custom-claims';
import { agentDid, isSelfAgent } from './self-agent';
import { assertMachineAudience } from './machine-audience';
import {
  assertExchangeableSubject,
  assertOwnActor,
  exchangedTtl,
  EXCHANGE_TOKEN_USE,
} from './exchange-subject';
import { expirySeconds } from './token-expiry';
import { exchangeableScopes } from './admin-scopes';
import { exchangeableWithoutOrganisation } from './scope-entitlement';
import { operatorSubject } from './operator-grant';
import { PrismaService } from '../prisma/prisma.service';
import { accountDisabledNoGrant, refuseDisabledAccount } from '../account/account-state';

/** RFC 8693 token-type identifiers we accept/issue for Token Exchange. */
const TOKEN_TYPE_ACCESS = 'urn:ietf:params:oauth:token-type:access_token';
const TOKEN_TYPE_JWT = 'urn:ietf:params:oauth:token-type:jwt';

export interface ClientCredentialsTokenInput {
  client: OAuthClient;
  requestedScope?: string;
  audience?: string;
  dpopJkt?: string;
  /** RFC 8705 §3.1 certificate thumbprint (base64url SHA-256 of the DER). */
  certThumbprint?: string;
}

@Injectable()
export class OAuthM2mService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly jwksService: JwksService,
    private readonly settings: SettingsService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  /** A person's token is exchanged only while the person has an account. */
  private async assertSubjectAccount(subject: Record<string, unknown>): Promise<void> {
    const userId = subject.userId;
    if (typeof userId !== 'string' || !this.prisma) return;
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'subject_token names no account',
      });
    }
  }

  /**
   * Issue a machine-to-machine access token via the
   * client_credentials grant (RFC 6749 §4.4). No user identity is
   * involved — the token's `sub` claim is the client's `companyId`
   * (or its `clientId` when companyId is not set), so downstream
   * services like brain key data per-tenant.
   *
   * Scopes are filtered against the client's `allowedScopes`: a
   * client cannot request brain:admin if it wasn't provisioned for
   * it. An empty request defaults to ALL the client's allowed scopes
   * — common pattern for service-to-service callers who don't want
   * to repeat the full scope list per request.
   *
   * Audience is honoured if the client passed one; otherwise the
   * token has no aud claim (caller's loss — they'd be rejected by
   * any service that audience-validates).
   *
   * The token is JWT-signed by the same JWKS the rest of the service
   * uses. Refresh tokens are NOT issued — client_credentials is
   * stateless by RFC; the caller re-fetches when the access token
   * nears expiry (see @inite/auth/machineToken for the SDK helper).
   */
  async issueClientCredentialsToken(
    input: ClientCredentialsTokenInput,
  ): Promise<{
    accessToken: string;
    expiresIn: number;
    scope: string;
    audience: string;
    tokenType: 'Bearer' | 'DPoP';
  }> {
    const { client, requestedScope, audience, dpopJkt, certThumbprint } = input;
    const grantedScopes = this.resolveClientCredentialsScopes(
      client,
      requestedScope,
    );

    // Audience binding — when the client has an explicit
    // allowedAudiences list, any requested audience must be in it.
    // Empty allow-list falls back to the legacy behaviour of using
    // clientId as the audience.
    const effectiveAudience = this.resolveExchangeAudience(client, audience);

    const issuer = this.configService.get<string>(
      'JWT_ISSUER',
      'http://localhost:3002',
    );
    // An agent that registered itself with its own key is somebody: its
    // did:web, whose document publishes that key (self-agent.ts).
    const sub = isSelfAgent(client)
      ? agentDid(issuer, client.clientId)
      : (client.companyId ?? client.clientId);
    // M2M tokens use a shorter TTL than user-flow tokens so a
    // deactivated machine client stops working within ≤5min — our
    // chosen revocation strategy in place of a real-time revocation
    // list. Override via JWT_M2M_ACCESS_TOKEN_EXPIRY.
    const ttl = expirySeconds(this.settings.value('JWT_M2M_ACCESS_TOKEN_EXPIRY', '5m'), 300);

    const claims: Record<string, unknown> = {
      sub,
      client_id: client.clientId,
      // The positive mark of a machine token (src/auth/token-use.ts).
      token_use: CLIENT_TOKEN_USE,
      scopes: grantedScopes,
      scope: grantedScopes.join(' '),
      // Per-client vertical claims (policy/packs) — allow-listed keys
      // only, so they cannot shadow the registered claims here.
      ...sanitizeCustomClaims(client.customClaims),
    };
    // Sender-constraint confirmation (RFC 7800 cnf). A client may present a
    // DPoP proof (RFC 9449 §6.1, jkt) and/or a client certificate (RFC 8705
    // §3.1, x5t#S256); resource servers verify whichever the token carries.
    const cnf: Record<string, string> = {};
    if (dpopJkt) cnf.jkt = dpopJkt;
    if (certThumbprint) cnf['x5t#S256'] = certThumbprint;
    if (Object.keys(cnf).length > 0) {
      claims.cnf = cnf;
    }

    // Seconds as a number: jsonwebtoken reads a unitless string as ms.
    const accessToken = this.jwtService.sign(claims, {
      expiresIn: ttl,
      audience: effectiveAudience,
      issuer,
    });

    return {
      accessToken,
      expiresIn: ttl,
      scope: grantedScopes.join(' '),
      audience: effectiveAudience,
      tokenType: dpopJkt ? 'DPoP' : 'Bearer',
    };
  }

  /**
   * RFC 8693 Token Exchange. Exchanges a presented subject_token (one of our
   * own signed access tokens / JWTs) for a new access token scoped down to a
   * target resource, carrying an `act` claim that names the requesting client
   * as the party acting on behalf of the subject (agent on-behalf-of
   * delegation). Authority can only narrow: the issued scope is bounded by the
   * subject token's scope and the calling client's allowedScopes.
   */
  async exchangeToken(input: TokenExchangeInput): Promise<{
    accessToken: string;
    expiresIn: number;
    scope: string;
    issuedTokenType: string;
    tokenType: 'Bearer';
  }> {
    const { client } = input;
    const okType =
      input.subjectTokenType === TOKEN_TYPE_ACCESS ||
      input.subjectTokenType === TOKEN_TYPE_JWT;
    if (!okType) {
      throw new BadRequestException('Unsupported subject_token_type');
    }

    // The operator claim crosses the exchange only on a fresh passkey
    // ceremony stated by the subject token (operator-grant.ts).
    const verified = this.verifyExchangeToken(input.subjectToken);
    // Issued to this client, not itself an exchange, and its person still
    // has an account (exchange-subject.ts).
    assertExchangeableSubject(verified, client.clientId);
    await this.assertSubjectAccount(verified);
    const { subject, ttlCap } = operatorSubject(this.settings, verified);
    // A token of an account disabled since it was issued is not exchanged.
    if (this.prisma && typeof subject.userId === 'string') {
      await refuseDisabledAccount(this.prisma, subject.userId).catch(() => {
        throw accountDisabledNoGrant();
      });
    }
    // A person's token passes admin-level scopes on only if it says the
    // person administers its org or the platform (admin-scopes.ts).
    // Nor does a person's token that names no organisation pass a product
    // scope on (scope-entitlement.ts).
    const subjectScopes = exchangeableWithoutOrganisation(
      this.settings,
      subject,
      exchangeableScopes(subject, this.claimScopes(subject)),
    );
    const grantedScopes = this.resolveExchangeScopes(
      input.requestedScope,
      subjectScopes,
      client.allowedScopes ?? [],
    );
    const effectiveAudience = this.resolveExchangeAudience(
      client,
      input.resource ?? input.audience,
    );

    // Actor: the party acting on behalf of the subject. Defaults to the
    // calling client; a presented actor_token nests its sub (RFC 8693 §4.1).
    let act: Record<string, unknown> = { sub: client.clientId };
    if (input.actorToken) {
      const actorClaims = this.verifyExchangeToken(input.actorToken);
      assertOwnActor(actorClaims, client.clientId);
      act = { sub: actorClaims.sub, client_id: client.clientId };
    }

    const m2mTtl = expirySeconds(this.settings.value('JWT_M2M_ACCESS_TOKEN_EXPIRY', '5m'), 300);
    // Never longer than what is left of the subject token.
    const ttl = exchangedTtl(subject, ttlCap === undefined ? m2mTtl : Math.min(m2mTtl, ttlCap));
    const issuer = this.configService.get<string>(
      'JWT_ISSUER',
      'http://localhost:3002',
    );

    const mcpDetails = this.subjectMcpAuthorizationDetails(subject);
    const accessToken = this.jwtService.sign(
      {
        sub: subject.sub,
        client_id: client.clientId,
        act,
        token_use: EXCHANGE_TOKEN_USE,
        scopes: grantedScopes,
        scope: grantedScopes.join(' '),
        ...this.subjectIdentityClaims(subject),
        // The exchanging client's own vertical claims (policy/packs) —
        // a tenant can pin ABAC policy to the BFF/agent client itself.
        ...sanitizeCustomClaims(client.customClaims),
        // RFC 9396: per-tool MCP grants the user consented to ride the
        // exchange — the target resource gates its MCP tools by them.
        ...(mcpDetails.length > 0 ? { authorization_details: mcpDetails } : {}),
      },
      { expiresIn: ttl, audience: effectiveAudience, issuer },
    );

    return {
      accessToken,
      expiresIn: ttl,
      scope: grantedScopes.join(' '),
      issuedTokenType: TOKEN_TYPE_ACCESS,
      tokenType: 'Bearer',
    };
  }

  /**
   * Resolve the granted scopes for a client_credentials grant: an empty
   * request defaults to ALL allowed scopes, otherwise every requested
   * scope must be in the client's allow-list.
   */
  private resolveClientCredentialsScopes(
    client: OAuthClient,
    requestedScope: string | undefined,
  ): string[] {
    const requested = (requestedScope ?? '').split(/\s+/).filter(Boolean);
    // No person stands behind this grant, so operator scopes need the mark
    // on the client row (operator-client.ts).
    const allowed = machineGrantableScopes(client);
    const grantedScopes =
      requested.length === 0
        ? allowed.slice()
        : requested.filter((s) => allowed.includes(s));

    if (requested.length > 0 && grantedScopes.length !== requested.length) {
      const denied = requested.filter((s) => !allowed.includes(s));
      throw new BadRequestException(
        `Scope(s) not allowed for this client: ${denied.join(', ')}`,
      );
    }

    if (grantedScopes.length === 0) {
      throw new BadRequestException(
        'No scopes available for this client_credentials grant',
      );
    }

    return grantedScopes;
  }

  private verifyExchangeToken(token: string): Record<string, unknown> {
    try {
      // kid-aware verify so a subject/actor token signed by any published
      // key still validates during a signing-key rotation overlap.
      if (this.jwksService.isRs256Enabled()) {
        return this.jwtService.verify(token, {
          publicKey: this.jwksService.verificationKeyForToken(token),
        });
      }
      return this.jwtService.verify(token);
    } catch {
      throw new BadRequestException(
        'subject_token or actor_token is invalid or expired',
      );
    }
  }

  /**
   * Identity context carried over from the subject token so the target
   * resource keeps tenant + role attribution across the exchange (e.g.
   * brain maps org→companyId and sub→userId for per-user memory).
   * Authorization-bearing claims are NOT copied — the issued scope was
   * already narrowed by resolveExchangeScopes above.
   */
  private subjectIdentityClaims(
    subject: Record<string, unknown>,
  ): Record<string, unknown> {
    const carried: Record<string, unknown> = {};
    // org_role says which org the role is held in, and `demo` that the org is
    // the read-only demo tenant: without them the target had `roles` alone
    // to go by, an array that names no org (issued-roles.ts).
    for (const key of ['org', 'org_id', 'org_role', 'org_slug', 'demo', 'roles']) {
      if (subject[key] !== undefined) carried[key] = subject[key];
    }
    // The one value the issuer ever writes: a resource server tells an INITE
    // operator from a tenant admin by it, across the exchange as well. The
    // subject token is ours and verified, so the claim is ours too.
    if (subject.platform_role === 'superadmin') {
      carried.platform_role = 'superadmin';
      // How and when the operator authenticated, when the subject says so.
      for (const key of ['amr', 'auth_time']) {
        if (subject[key] !== undefined) carried[key] = subject[key];
      }
    }
    return carried;
  }

  /**
   * RFC 9396 details carried across the exchange. Only the MCP grant
   * type rides along — those entries are user-consented per-tool
   * permissions the exchanged token's resource enforces. Other types
   * (e.g. payment_initiation) stay bound to the original audience.
   */
  private subjectMcpAuthorizationDetails(
    subject: Record<string, unknown>,
  ): unknown[] {
    const raw = subject.authorization_details;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (d): d is Record<string, unknown> =>
        typeof d === 'object' &&
        d !== null &&
        (d as { type?: unknown }).type === MCP_AUTHORIZATION_DETAILS_TYPE,
    );
  }

  private claimScopes(claims: Record<string, unknown>): string[] {
    if (Array.isArray(claims.scopes)) return claims.scopes as string[];
    if (typeof claims.scope === 'string') {
      return claims.scope.split(/\s+/).filter(Boolean);
    }
    return [];
  }

  /** Issued scope = requested ∩ subject authority ∩ client allow-list. */
  private resolveExchangeScopes(
    requested: string | undefined,
    subjectScopes: string[],
    clientAllowed: string[],
  ): string[] {
    let ceiling = subjectScopes;
    if (clientAllowed.length > 0) {
      ceiling = ceiling.filter((s) => clientAllowed.includes(s));
    }
    const req = (requested ?? '').split(/\s+/).filter(Boolean);
    if (req.length === 0) {
      if (ceiling.length === 0) {
        throw new BadRequestException('No scopes available for token exchange');
      }
      return ceiling;
    }
    const denied = req.filter((s) => !ceiling.includes(s));
    if (denied.length > 0) {
      throw new BadRequestException(
        `Requested scope exceeds the subject token: ${denied.join(', ')}`,
      );
    }
    return req;
  }

  private resolveExchangeAudience(
    client: OAuthClient,
    audience: string | undefined,
  ): string {
    const allowedAud = client.allowedAudiences ?? [];
    if (audience) {
      if (allowedAud.length > 0 && !allowedAud.includes(audience)) {
        throw new BadRequestException(
          `Audience "${audience}" is not allowed for this client`,
        );
      }
      assertMachineAudience(client, audience);
      return audience;
    }
    return allowedAud[0] ?? client.clientId;
  }
}
