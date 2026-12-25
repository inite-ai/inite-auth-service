import { machineGrantableScopes } from './operator-client';
import { Injectable, BadRequestException, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { OAuthClient } from '@prisma/client';
import { TokenExchangeInput } from './dto/token-exchange.input';
import { JwksService } from '../common/jwks.service';
import { SettingsService } from '../common/settings/settings.service';
import { assertMachineAudience } from './machine-audience';
import {
  assertExchangeableSubject,
  assertOwnActor,
  exchangedTtl,
} from './exchange-subject';
import { expirySeconds } from './token-expiry';
import { exchangeableScopes } from './admin-scopes';
import { exchangeableWithoutOrganisation } from './scope-entitlement';
import { operatorSubject } from './operator-grant';
import { PrismaService } from '../prisma/prisma.service';
import { accountDisabledNoGrant, refuseDisabledAccount } from '../account/account-state';
import { TokenMintService } from '../tokens/token-mint.service';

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
  private readonly tokenMint: TokenMintService;

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly jwtService: JwtService,
    configService: ConfigService,
    private readonly jwksService: JwksService,
    private readonly settings: SettingsService,
    @Optional() private readonly prisma?: PrismaService,
    // Optional: unit fixtures build this service without it, and it then
    // mints over the JwtService it was given (TokenMintService.over).
    @Optional() tokenMint?: TokenMintService,
  ) {
    this.tokenMint = tokenMint ?? TokenMintService.over({ jwt: jwtService, config: configService, settings });
  }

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

    // M2M tokens use a shorter TTL than user-flow tokens so a
    // deactivated machine client stops working within ≤5min — our
    // chosen revocation strategy in place of a real-time revocation
    // list. Override via JWT_M2M_ACCESS_TOKEN_EXPIRY.
    const ttl = expirySeconds(this.settings.value('JWT_M2M_ACCESS_TOKEN_EXPIRY', '5m'), 300);

    // The claims (sub, token_use, scopes, cnf) are built at signing
    // (tokens/client-token-claims.ts).
    const accessToken = this.tokenMint.client({
      client,
      scopes: grantedScopes,
      audience: effectiveAudience,
      ttl,
      dpopJkt,
      certThumbprint,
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
    // calling client; a presented actor_token nests its sub (RFC 8693 §4.1,
    // tokens/delegated-token-claims.ts).
    let actor: Record<string, unknown> | undefined;
    if (input.actorToken) {
      const actorClaims = this.verifyExchangeToken(input.actorToken);
      assertOwnActor(actorClaims, client.clientId);
      actor = actorClaims;
    }

    const m2mTtl = expirySeconds(this.settings.value('JWT_M2M_ACCESS_TOKEN_EXPIRY', '5m'), 300);
    // Never longer than what is left of the subject token.
    const ttl = exchangedTtl(subject, ttlCap === undefined ? m2mTtl : Math.min(m2mTtl, ttlCap));

    // The claims (act, the carried identity, the MCP details) are built at
    // signing (tokens/delegated-token-claims.ts).
    const accessToken = this.tokenMint.delegated({
      client,
      subject,
      actor,
      scopes: grantedScopes,
      audience: effectiveAudience,
      ttl,
    });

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
