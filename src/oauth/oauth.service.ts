import { Injectable, BadRequestException, UnauthorizedException, NotFoundException, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as crypto from 'crypto';
import { Prisma, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PkceService } from './pkce.service';
import { assertS256Method } from './pkce-method';
import { IdentityService } from '../identity/identity.service';
import { EmailService } from '../email/email.service';
import { CreateAuthorizationCodeInput } from './dto/create-authorization-code.input';
import { OAuthTokenIssuerService } from './oauth-token-issuer.service';
import { ERASED_REPLAY, eraseExpiredReplays, keptPairsIn } from './refresh-grace';
import { AuthorizationDetailsService } from './authorization-details.service';
import { AuthorizationDetail } from './contracts/authorization-detail';
import { grantableScope, type ScopeBoundClient } from './oauth-scopes.registry';
import { StepUpService } from './step-up.service';
import { WALLET_ACR, hasWalletGrant, withWalletScopeGrant } from './wallet-grant';
import { assertResourceAllowed, assertResourceNamed } from './resource-registry';
import { CustomerLaneService } from './customer-lane.service';
import type { LaneClient, LaneOrg } from './customer-lane';
import { telegramIdClaim, type TelegramClaimQuery } from './telegram-claim';
import { refuseGrantFor } from './grant-valves';
import { SettingsService } from '../common/settings/settings.service';
import type { IssuedTokens } from './token-support';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { AuthFreshnessService } from './auth-freshness.service';
import { authTimeOf, codeAuthnContext } from './code-authn';

export interface ExchangeAuthorizationCodeInput {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier?: string;
  /** RFC 9449: thumbprint of the DPoP key proven on the token request. */
  dpopJkt?: string;
}

/** Stateless; used to check a session's assurance where no request is at hand. */
const STEP_UP = new StepUpService();

@Injectable()
export class OAuthService {
  private readonly oauthLogger = new Logger(OAuthService.name);

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly pkceService: PkceService,
    private readonly identityService: IdentityService,
    private readonly emailService: EmailService,
    private readonly tokenIssuer: OAuthTokenIssuerService,
    private readonly authorizationDetails: AuthorizationDetailsService,
    @Optional() private readonly customerLane?: CustomerLaneService,
    @Optional() private readonly settings?: SettingsService,
    @Optional() private readonly clients?: OAuthClientRegistryService,
    @Optional() private readonly freshness?: AuthFreshnessService,
  ) {}

  /**
   * The row a code is issued against. A metadata-document client has none
   * until now: its row is written here, where a person has approved it and
   * the first code is about to name it (client-metadata-document.ts).
   */
  private async codeClientRow(clientId: string) {
    const select = { clientId: true, companyId: true, customerLane: true } as const;
    const row = await this.prisma.oAuthClient.findUnique({ where: { clientId }, select });
    if (row || !this.clients) return row;
    await this.clients.keepMetadataDocumentClient(clientId);
    return this.prisma.oAuthClient.findUnique({ where: { clientId }, select });
  }

  /** The customer-lane org an /authorize request is for (customer-lane.ts), or null. Throws on a bad hint. */
  async customerLaneOrg(client: LaneClient, hint: { organization?: string; customer?: string }): Promise<LaneOrg | null> {
    return (await this.customerLane?.orgFor({ client, organization: hint.organization, customer: hint.customer })) ?? null;
  }

  /** Whether a lane sign-in must start again passwordless: a would-be customer with a password session. */
  async customerLaneNeedsPasswordless(org: LaneOrg | null, who: { userId: string; amr: string[] }): Promise<boolean> {
    if (!org || !this.customerLane) return false;
    return (await this.customerLane.verdict({ ...who, org })) === 'passwordless';
  }

  /**
   * Look up a user by id. Lets controllers stay out of the persistence
   * layer (see eslint import/no-restricted-paths).
   */
  async findUserById(userId: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id: userId } });
  }

  /** Resolve a user's DID from their id, or null if absent. */
  async getUserDid(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { did: true } });
    return user?.did ?? null;
  }

  /**
   * Normalize the requested scope into the one to grant: the client's own
   * `allowedScopes` plus the OIDC baseline, or the open-registration set for
   * a dynamically registered client (see grantableScope).
   */
  normalizeScope(requestedScope: string, client?: ScopeBoundClient): string {
    return grantableScope(client, requestedScope);
  }

  /**
   * Create authorization code.
   *
   * `nonce` is the OIDC nonce parameter (core §3.1.2.1) and gets
   * round-tripped into the id_token claims at /token. We store it
   * verbatim — the spec leaves length+format to the RP — and only
   * embed it when present, so legacy OAuth2-only clients don't get
   * an unexpected claim.
   */
  async createAuthorizationCode(input: CreateAuthorizationCodeInput): Promise<string> {
    // The single valve again: no code-issuing path (authorize, create-code,
    // Telegram) hands a code to a demo persona, a disabled account or a
    // password account with an unverified address (grant-valves.ts).
    await refuseGrantFor(this.prisma, this.settings, input.userId);
    // OIDC prompt=login / max_age, the single valve again: a session older
    // than the request for this PKCE challenge allows gets no code, whichever
    // endpoint asks and whatever the page sent (auth-freshness.service.ts).
    await this.freshness?.assertFresh(input, input.authAt);
    const code = crypto.randomBytes(32).toString('base64url');

    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    // Resolve companyId from the client row so the auth-code row
    // carries the tenant scope. A separate query keeps this cheap
    // even when the caller already validated the client elsewhere.
    const clientRow = await this.codeClientRow(input.clientId);

    // RFC 9396: validate the raw authorization_details here (the single valve
    // covering both the direct-authorize and consent code-issuance paths).
    // Throws invalid_authorization_details on any violation.
    // PKCE is S256 only, on every code-issuing path (the create-code one
    // stored `plain` before): the single valve again.
    assertS256Method(input.codeChallengeMethod);
    // `wallet:pay` is the wallet grant with its default limits on every path
    // into this valve, not only GET /authorize: a code never carries the bare
    // scope without the grant, so the passkey rule below cannot be skipped by
    // entering the flow somewhere else.
    const details = this.authorizationDetails.parse(withWalletScopeGrant(input.scope, input.authorizationDetails));
    // Money: an agent gets the person's wallet only on a passkey-approved
    // consent. The single valve again — both code-issuance paths pass here.
    if (hasWalletGrant(details) && STEP_UP.sessionRank(input.amr ?? []) < 3) {
      throw new UnauthorizedException({
        error: 'insufficient_user_authentication',
        error_description: 'Approving wallet access needs a passkey',
        acr_values: WALLET_ACR,
      });
    }

    // The customer lane: the single valve again, so the direct-authorize and
    // the create-code paths both admit the person before a code exists.
    const companyId = await this.codeTenant(input, clientRow);

    await this.prisma.authorizationCode.create({
      data: {
        code,
        userId: input.userId,
        clientId: input.clientId,
        // A lane code is for the hinted org: the token is issued for it.
        companyId,
        redirectUri: input.redirectUri,
        scope: input.scope,
        codeChallenge: input.codeChallenge,
        codeChallengeMethod: input.codeChallengeMethod,
        nonce: input.nonce ?? null,
        acrValues: input.acrValues ?? null,
        resource: input.resource ?? null,
        authorizationDetails: details ? (details as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
        amr: input.amr ?? [],
        passkeyAuthAt: input.passkeyAt ?? null,
        authTime: authTimeOf(input.authAt),
        expiresAt,
        used: false,
      },
    });

    return code;
  }

  /**
   * customer-lane.ts: for a lane client with an `organization` hint, admit the
   * person (a new `customer`, or the member they are): the code is for that
   * org. Otherwise the code carries the client's own companyId, as before.
   */
  private async codeTenant(input: CreateAuthorizationCodeInput, clientRow: LaneClient | null): Promise<string | null> {
    if (!clientRow) return null;
    const org = await this.customerLane?.orgFor({ client: clientRow, organization: input.organization, customer: input.customer });
    if (!org) return clientRow.companyId;
    await this.customerLane!.admit({ userId: input.userId, clientId: input.clientId, org, amr: input.amr ?? [] });
    return org.companyId;
  }

  /**
   * Exchange authorization code for tokens.
   *
   * Atomicity: the code is claimed via a single UPDATE WHERE used=false
   * (Postgres' atomic single-row update guarantees only one concurrent
   * request wins). Two parallel /token requests with the same code can no
   * longer both pass the used-check — exactly one succeeds.
   *
   * Code-replay defense: if the claim fails because the code was already
   * used, treat it as theft and revoke the entire refresh-token family
   * issued from that code's user+client (RFC 6819 §4.4.1.1).
   */
  async exchangeAuthorizationCode(
    input: ExchangeAuthorizationCodeInput,
  ): Promise<IssuedTokens> {
    const { code, clientId, redirectUri, codeVerifier } = input;
    const claim = await this.prisma.authorizationCode.updateMany({
      where: {
        code,
        clientId,
        redirectUri,
        used: false,
        expiresAt: { gt: new Date() },
      },
      data: { used: true },
    });

    if (claim.count !== 1) {
      await this.handleCodeClaimFailure(code);
    }

    const authCode = await this.prisma.authorizationCode.findUnique({
      where: { code },
      include: { user: true },
    });
    if (!authCode) {
      // Should never happen — we just claimed this row.
      throw new BadRequestException('Authorization code not found after claim');
    }

    if (authCode.codeChallenge) {
      if (!codeVerifier) {
        throw new BadRequestException('Code verifier required');
      }

      const isValid = this.pkceService.verifyCodeChallenge(
        codeVerifier,
        authCode.codeChallenge,
        authCode.codeChallengeMethod || 'S256',
      );

      if (!isValid) {
        throw new BadRequestException('Invalid code verifier');
      }
    }

    // RFC 8707: if the code carries a requested resource, bind the issued
    // access token's audience to it (validated against the client's
    // allowedAudiences). Undefined result → audience stays the clientId.
    const audience = await this.resolveCodeAudience(clientId, authCode.resource);

    const scope = authCode.scope ?? '';
    const tokens = await this.tokenIssuer.generateTokens({
      user: authCode.user,
      clientId,
      scope,
      // The org the code was issued for (a customer-lane code's hinted org).
      tenant: authCode.companyId,
      nonce: authCode.nonce ?? undefined,
      audience,
      authnContext: codeAuthnContext(authCode),
      // RFC 9396: forward the grant captured on the code into the token.
      authorizationDetails:
        (authCode.authorizationDetails as AuthorizationDetail[] | null) ?? undefined,
      // RFC 9449: the key proven on this token request, if any.
      dpopJkt: input.dpopJkt,
    });

    // Best-effort: if this is the first successful token exchange
    // between this user and this client, notify the user so they
    // have an audit trail of "what apps did I authorize?" outside
    // the admin panel. We check for any pre-existing (non-revoked)
    // refresh token from before this generateTokens() call — the
    // new one we just minted will be present too, so we exclude it
    // by created_at ordering rather than count.
    this.notifyFirstTimeConsent(authCode.user, clientId, scope).catch(
      (err) =>
        this.oauthLogger.warn(
          `first-time-consent notification failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
    );

    return tokens;
  }

  /**
   * Code-claim failed (already used / expired / unknown). If the code exists
   * and was already used, treat it as replay and revoke the refresh-token
   * family issued from that code's user+client (RFC 6819 §4.4.1.1). Always
   * throws — the caller's claim did not win the atomic UPDATE.
   */
  private async handleCodeClaimFailure(code: string): Promise<never> {
    const replay = await this.prisma.authorizationCode.findUnique({
      where: { code },
    });
    if (replay && replay.used) {
      this.oauthLogger.warn(
        `Authorization code replay detected — revoking refresh-token family for user=${replay.userId} client=${replay.clientId}`,
      );
      const family = { userId: replay.userId, clientId: replay.clientId };
      await this.prisma.refreshToken.updateMany({
        where: { ...family, revoked: false },
        data: { revoked: true, revokedAt: new Date() },
      });
      await this.prisma.refreshToken.updateMany({ where: keptPairsIn(family), data: ERASED_REPLAY });
    }
    throw new BadRequestException('Invalid or expired authorization code');
  }

  /**
   * RFC 8707 audience resolution for the authorization_code flow. Mirrors
   * the M2M `resolveExchangeAudience` rule: when the client restricts
   * `allowedAudiences`, the requested resource MUST be in that list or the
   * request is rejected — a restricted client can never mint a token for an
   * arbitrary audience. Returns `undefined` when the code carried no
   * resource, so the token issuer keeps its default (clientId) audience;
   * a dcr_* or metadata-document client gets `invalid_target` instead
   * (resource-registry.ts mustNameResource).
   */
  private async resolveCodeAudience(
    clientId: string,
    resource: string | null,
  ): Promise<string | undefined> {
    assertResourceNamed({ clientId }, resource);
    if (!resource) return undefined;

    const client = await this.prisma.oAuthClient.findUnique({
      where: { clientId },
      select: { allowedAudiences: true, isPublic: true, redirectUris: true },
    });
    const allowedAud = client?.allowedAudiences ?? [];
    if (allowedAud.length > 0 && !allowedAud.includes(resource)) {
      throw new BadRequestException(
        `Resource "${resource}" is not allowed for this client`,
      );
    }
    // No allow-list of its own: a dcr_* or public client binds only to a
    // registered family resource, any other client only to itself
    // (resource-registry.ts).
    assertResourceAllowed(
      {
        clientId,
        isPublic: client?.isPublic,
        allowedAudiences: allowedAud,
        redirectUris: client?.redirectUris ?? [],
      },
      resource,
    );
    return resource;
  }

  /**
   * Send the "you authorized this app" email exactly once per
   * (user, client). Skipped when a non-revoked refresh token already
   * existed before this exchange — that means the grant isn't new.
   */
  private async notifyFirstTimeConsent(
    user: User,
    clientId: string,
    scope: string,
  ): Promise<void> {
    try {
      // Count refresh tokens for this user+client created MORE than
      // 5 seconds ago. The one we just minted is younger than that,
      // so a count of 0 means "this was the first issuance".
      const cutoff = new Date(Date.now() - 5000);
      const priorCount = await this.prisma.refreshToken.count({
        where: {
          userId: user.id,
          clientId,
          createdAt: { lt: cutoff },
        },
      });
      if (priorCount > 0) return;

      const client = await this.prisma.oAuthClient.findUnique({
        where: { clientId },
        select: { name: true },
      });
      const scopes = scope ? scope.split(/\s+/).filter(Boolean) : [];
      await this.emailService.sendOAuthConsentGranted(
        { email: user.email ?? '', name: user.name ?? undefined },
        client?.name ?? clientId,
        scopes,
      );
    } catch (e: unknown) {
      this.oauthLogger.warn(
        `first-time-consent notification failed: ${e instanceof Error ? e.message : 'unknown'}`,
      );
    }
  }

  /**
   * Get user info (OIDC endpoint)
   */
  async getUserInfo(
    userId: string,
    grant?: Pick<TelegramClaimQuery, 'clientId' | 'scope'>,
  ): Promise<Record<string, unknown>> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const wallets = await this.identityService.getWallets(userId);

    return {
      sub: user.did,
      email: user.email,
      email_verified: user.emailVerified,
      name: user.name,
      picture: user.avatarUrl,
      did: user.did,
      wallets: wallets.map((w) => ({
        address: w.address,
        chain: w.chain,
      })),
      ...(grant ? await telegramIdClaim(this.prisma, { userId, ...grant }) : {}),
    };
  }

  getFrontendUrl(): string {
    return this.configService.get<string>('FRONTEND_URL', 'http://localhost:3000');
  }

  /**
   * Cleanup expired codes and tokens — runs every hour
   */
  @Cron(CronExpression.EVERY_HOUR)
  async cleanupExpired(): Promise<void> {
    this.oauthLogger.log('Cleaning up expired tokens and codes...');
    const now = new Date();

    await this.prisma.authorizationCode.deleteMany({
      where: { expiresAt: { lt: now } },
    });

    const { count } = await this.prisma.refreshToken.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    if (count) {
      this.oauthLogger.log(`Deleted ${count} expired refresh tokens`);
    }
    // Refresh reuse grace: a rotation's kept pair lives no longer than its window.
    await eraseExpiredReplays(this.prisma, now);
  }
}
