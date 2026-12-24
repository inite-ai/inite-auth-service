import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { Optional } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SsfEmitterService } from '../ssf/ssf-emitter.service';
import { AuthorizationDetail } from './contracts/authorization-detail';
import { PersonalWorkspaceService } from './personal-workspace.service';
import { CAEP_EVENTS } from '../ssf/caep-event-types';
import { SettingsService } from '../common/settings/settings.service';
import { sanitizeCustomClaims } from './custom-claims';
import { currentDeviceMetadata } from '../common/device-metadata';
import { AgentsService } from './agents.service';
import { hashRefreshToken, refreshTokenSecret } from './refresh-token-secret';
import { platformRoleClaim } from './platform-role-claim';
import { operatorGrant } from './operator-grant';
import { operatorGrantContext } from './operator-client-lookup';
import { signingContext, type SigningContext } from './signing-context';
import { grantedScope } from './granted-scope';
import { issuedRoles } from './issued-roles';
import { type RefreshBoundClient } from './refresh-bounds';
import { isDemoOrganization } from '../organizations/demo-tenant';
import { orgClaims, type OrgContext } from './org-claims';
import { staffRoles, tokenTenant } from './customer-lane';
import { chooseTokenMembership } from './token-organisation';
import { claimedOrgRole } from '../rbac/reserved-roles';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import type { IssuedTokens } from './token-support';
import {
  describeGrace,
  ERASED_REPLAY,
  keptPairsAround,
  type RefreshTokenGate,
} from './refresh-grace';
import { FieldCrypto } from '../common/field-crypto';
import { RefreshGrant } from './refresh-grant';
import { boundRefreshKey, type RefreshProof } from './refresh-dpop';
import { accessTokenClaims } from './access-token-claims';
import { refreshTokenLife, type LifetimeClient } from './refresh-lifetime';
import { telegramIdClaim } from './telegram-claim';
import { demoNoGrant, isDemoPersonaUser } from '../auth/demo-boundary';
import { refuseUnverifiedToken } from '../auth/verified-email';
import { accountDisabledNoGrant, isAccountDisabled } from '../account/account-state';
import { emitSecurityEvent } from '../security-events/emit';

export interface GenerateTokensInput {
  user: User;
  clientId: string;
  scope: string;
  rotatedFrom?: string;
  nonce?: string;
  /**
   * How the grant was authenticated. `passkeyAt` is when its last passkey
   * ceremony completed: the operator rule reads it (operator-grant.ts) and
   * the refresh token carries it across rotation.
   */
  authnContext?: { amr?: string[]; acr?: string; passkeyAt?: Date | null };
  /**
   * RFC 8707 resource-bound audience for the ACCESS token. When set, the
   * access token's `aud` becomes this value instead of the clientId. The
   * id_token `aud` is NOT affected — it stays the clientId per OIDC core.
   */
  audience?: string;
  /**
   * RFC 9396 authorization_details granted for this token. Emitted as an
   * access-token claim and persisted on the refresh token so rotation keeps
   * the same grant.
   */
  authorizationDetails?: AuthorizationDetail[];
  /**
   * The org (Organization.companyId) the grant was made for: the code's or the
   * refresh token's companyId. Honoured only for a customer-lane client, whose
   * code names the hinted org (customer-lane.ts); every other client keeps
   * choosing by its own companyId, as before.
   */
  tenant?: string | null;
  /**
   * Set by a rotation: when the sign-in behind the refresh-token family
   * happened and when the family ends (refresh-lifetime.ts). A first grant
   * leaves it out and the family starts now.
   */
  family?: { startedAt: Date; endsAt: Date };
  /**
   * RFC 9449: thumbprint of the DPoP key proven on this token request. The
   * access token carries it as `cnf.jkt`; a public client's refresh token is
   * bound to it as well (§5), a confidential client's is not.
   */
  dpopJkt?: string;
}

/** The id_token's input: identity claims resolved before signing (telegram-claim.ts). */
type IdTokenInput = GenerateTokensInput & { identityClaims?: Record<string, string> };

@Injectable()
export class OAuthTokenIssuerService implements OnApplicationBootstrap {
  private readonly refreshGrant: RefreshGrant;

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly settings: SettingsService,
    @Optional() private readonly ssf?: SsfEmitterService,
    // Optional: unit fixtures build this service with four arguments, and
    // without it resolveOrgContext simply never provisions — the
    // behaviour every deployment had before the flag existed.
    @Optional() private readonly personalWorkspace?: PersonalWorkspaceService,
    // Optional for the same reason: without it no token carries an agent.
    @Optional() private readonly agents?: AgentsService,
    // Optional: without it the refresh-reuse paths are logged, not audited.
    @Optional() private readonly audit?: OAuthAuditService,
    // Optional: without it (or without FIELD_ENCRYPTION_KEY) no rotation's
    // pair is kept, so the refresh reuse grace is off.
    @Optional() private readonly fieldCrypto?: FieldCrypto,
  ) {
    this.refreshGrant = new RefreshGrant({
      prisma,
      settings,
      secret: () => this.getRefreshTokenSecret(),
      issue: (input, gate) => this.generateTokens(input, gate),
      signalRevoked: (did, companyId) => this.signalTokenRevoked(did, companyId),
      audit,
      fieldCrypto,
    });
  }

  /** Say at boot whether the refresh reuse grace is on (after the settings snapshot loads). */
  onApplicationBootstrap(): void {
    new Logger(OAuthTokenIssuerService.name).log(describeGrace(this.settings, this.fieldCrypto));
  }

  private getRefreshTokenSecret(): string {
    return refreshTokenSecret(this.configService);
  }

  /**
   * Generate access token, refresh token, and ID token.
   *
   * `rotatedFrom`, when present, is the id of the previous refresh token
   * in the rotation chain. Setting it on creation (rather than via a
   * second updateMany after) is what fixes the previous silent-corruption
   * bug — bcrypt's salted hash made the post-create lookup never match.
   *
   * `gate`, when present, runs in the same transaction as the refresh-token
   * insert, with the pair about to be returned, and may abort it
   * (RefreshGateRefused): the rotation claim, which also keeps the pair for
   * the reuse grace (refresh-grace.ts).
   */
  async generateTokens(asked: GenerateTokensInput, gate?: RefreshTokenGate): Promise<IssuedTokens> {
    // Every user grant passes here (code, refresh, device): a demo persona
    // gets its tokens from the demo grant alone (demo-boundary.ts).
    if (isDemoPersonaUser(asked.user)) throw demoNoGrant();
    // Nor does a disabled account: code, refresh, device and wallet grants
    // all load the full row, so the markers are there to read (account-state.ts).
    if (isAccountDisabled(asked.user)) throw accountDisabledNoGrant();
    // The same valve for a password account with an unverified address: a code
    // or refresh token it got earlier buys nothing (verified-email.ts).
    refuseUnverifiedToken(this.settings, asked.user);
    // Operator power needs a recent passkey: an operator's grant without one
    // is issued as an ordinary user's, here, for every claim below.
    const grantContext = await operatorGrantContext(this.prisma, asked);
    const operator = operatorGrant(this.settings, asked.user, grantContext);
    asked = { ...asked, user: operator.user };
    const sctx = signingContext(this.configService, this.settings, operator);
    // A third-party application acts as an agent of the person (RFC 8693 `act`).
    const act = await this.agents?.actFor(asked.user.id, asked.clientId, asked.authorizationDetails);
    const orgCtx = { ...(await this.resolveOrgContext(asked)), act };
    // Admin-level scopes are per person: only an owner/admin of the org the
    // token names, or a platform operator, keeps them (admin-scopes.ts).
    // Every user grant and every rotation passes here, so the access token,
    // the response's `scope` and the stored refresh token all say the same.
    const input = { ...asked, scope: grantedScope({ settings: this.settings, audit: this.audit }, asked, orgCtx) };

    const accessToken = this.buildAccessToken(input, sctx, orgCtx);
    // id_token only: the access token goes to resource servers, which never need it.
    const identityClaims = await telegramIdClaim(this.prisma, {
      userId: input.user.id,
      clientId: input.clientId,
      scope: input.scope,
    });
    const idToken = this.buildIdToken({ ...input, identityClaims }, sctx, orgCtx);

    const issued: IssuedTokens = {
      accessToken,
      refreshToken: crypto.randomBytes(32).toString('base64url'),
      idToken,
      // The access token's real lifetime, so a client refreshes when it must.
      expiresIn: sctx.accessTokenTtl,
      scope: input.scope,
      ...(input.dpopJkt ? { tokenType: 'DPoP' as const } : {}),
    };
    await this.persistRefreshToken(input, issued, gate);
    return issued;
  }

  private buildAccessToken(
    input: GenerateTokensInput,
    sctx: SigningContext,
    orgCtx: OrgContext,
  ): string {
    return this.jwtService.sign(accessTokenClaims(input, sctx, orgCtx), {
      expiresIn: sctx.accessTokenTtl,
      // RFC 8707: bind the access-token audience to the requested
      // resource when present; otherwise default to the clientId.
      audience: input.audience ?? input.clientId,
      issuer: sctx.issuer,
    });
  }

  private buildIdToken(
    input: IdTokenInput,
    sctx: SigningContext,
    orgCtx: OrgContext,
  ): string {
    const { user, clientId, nonce } = input;
    const authnContext = input.authnContext ?? {};
    // nonce goes ONLY into the id_token per OIDC core §2 — access_token
    // does not carry it because RPs validate nonces on the id_token side.
    const idTokenClaims: Record<string, unknown> = {
      sub: user.did,
      email: user.email,
      email_verified: user.emailVerified,
      name: user.name,
      picture: user.avatarUrl,
      roles: orgCtx.roles,
      ...platformRoleClaim(user),
      ...orgClaims(orgCtx),
      ...input.identityClaims,
    };
    if (nonce) idTokenClaims.nonce = nonce;
    // amr is RFC 8176 — list of methods that authenticated the user
    // for this session. acr is a coarser bucket the RP can compare
    // against acr_values_supported. Both ride the id_token only.
    if (authnContext.amr && authnContext.amr.length > 0) {
      idTokenClaims.amr = authnContext.amr;
    }
    if (authnContext.acr) idTokenClaims.acr = authnContext.acr;
    Object.assign(idTokenClaims, sctx.operatorProof);

    return this.jwtService.sign(idTokenClaims, {
      expiresIn: sctx.accessTokenTtl,
      audience: clientId,
      issuer: sctx.issuer,
    });
  }

  /**
   * Resolve the roles + org context to stamp on issued tokens. Backward
   * compatible: by default (RBAC_TOKEN_CLAIMS_ENABLED unset) it returns just
   * the legacy metadata.roles so existing consumers are unchanged. When
   * enabled, roles become metadata.roles plus the person's role in the ONE org
   * the token names, and org/org_id claims are added for the org matching the
   * client's tenant (companyId), else the one token-organisation.ts picks.
   * A role held in any other org is not in the token (issued-roles.ts).
   */
  private async resolveOrgContext(input: GenerateTokensInput): Promise<OrgContext> {
    const metadata = input.user.metadata as { roles?: string[] } | null;
    const metaRoles: string[] = Array.isArray(metadata?.roles) ? metadata.roles : [];
    // Every `roles` this method returns goes through issuedRoles: the org
    // role of the org the token names only, and no bare `admin` for anyone
    // but a platform operator (issued-roles.ts).
    const rolesFor = (orgRole?: string | null) =>
      issuedRoles({ user: input.user, accountRoles: metaRoles, orgRole });
    // The client row is fetched regardless of the RBAC flag: per-client
    // custom claims (policy/packs) are a vertical-facing channel, not an
    // RBAC feature, and must survive the flag being off.
    const clientRow = await this.prisma.oAuthClient.findUnique({
      where: { clientId: input.clientId },
      select: { companyId: true, customClaims: true, customerLane: true },
    });
    const customClaims = sanitizeCustomClaims(clientRow?.customClaims);
    const base: OrgContext = {
      roles: rolesFor(),
      ...(Object.keys(customClaims).length > 0 ? { customClaims } : {}),
    };
    if (!this.settings.flag('RBAC_TOKEN_CLAIMS_ENABLED')) {
      return base;
    }

    // Active only: a membership that waits for the person's agreement
    // (`pending`) names nothing. Ordered, so the choice below is the same
    // on every request (token-organisation.ts).
    const memberships = await this.prisma.membership.findMany({
      where: { userId: input.user.id, status: 'active' },
      include: { organization: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const chosen = chooseTokenMembership(memberships, {
      clientId: input.clientId,
      tenant: tokenTenant(clientRow, input.tenant),
      customerLane: clientRow?.customerLane === true,
    });
    if (!chosen) {
      // No organisation this client may name: the person's own workspace,
      // when the request calls for one, else no organisation at all.
      const provisioned = await this.personalWorkspace?.provisionFor(input);
      if (!provisioned) return base;
      return {
        ...base,
        roles: rolesFor('owner'),
        org: provisioned.companyId,
        orgId: provisioned.id,
        orgRole: 'owner',
        orgSlug: provisioned.slug,
      };
    }

    // A reserved name on an organisation's own role is never said as that
    // name (rbac/reserved-roles.ts).
    const orgRole = claimedOrgRole(chosen.role);
    return {
      ...base,
      // A customer's role is in org_role alone (customer-lane.ts rule 6).
      roles: rolesFor(staffRoles([{ role: orgRole }])[0]),
      org: chosen.organization.companyId,
      orgId: chosen.organizationId,
      orgRole,
      orgSlug: chosen.organization.slug,
      demo: isDemoOrganization(chosen.organization),
    };
  }

  private async persistRefreshToken(
    input: GenerateTokensInput,
    issued: IssuedTokens,
    gate?: RefreshTokenGate,
  ): Promise<void> {
    const { user, clientId, scope, nonce, rotatedFrom } = input;
    const authnContext = input.authnContext ?? {};
    const tokenLookup = hashRefreshToken(issued.refreshToken, this.getRefreshTokenSecret());

    // Seven days, never past the end of the family (refresh-lifetime.ts).
    const { expiresAt, familyStartedAt } = refreshTokenLife(input.family);

    // Tenant scope is stamped on the refresh token at issue-time so
    // admin reads can filter by companyId without joining oauth_clients
    // (and survive a client delete).
    const clientRow = await this.prisma.oAuthClient.findUnique({
      where: { clientId },
      select: { companyId: true, customerLane: true, isPublic: true },
    });

    const data: Prisma.RefreshTokenUncheckedCreateInput = {
      tokenLookup,
      userId: user.id,
      clientId,
      // A customer-lane token keeps its org across rotation.
      companyId: tokenTenant(clientRow, input.tenant),
      scope,
      nonce: nonce ?? null,
      amr: authnContext.amr ?? [],
      passkeyAuthAt: authnContext.passkeyAt ?? null,
      ...currentDeviceMetadata(), // ip, userAgent
      lastUsedAt: new Date(),
      // RFC 8707: persist the bound resource so rotation keeps the audience.
      resource: input.audience ?? null,
      // RFC 9449 §5: a public client's refresh token is bound to its key.
      dpopJkt: boundRefreshKey(clientRow, input.dpopJkt),
      // RFC 9396: persist the grant so rotation re-emits the same details.
      authorizationDetails: input.authorizationDetails?.length
        ? (input.authorizationDetails as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull,
      expiresAt,
      familyStartedAt,
      revoked: false,
      rotatedFrom: rotatedFrom ?? null,
    };
    if (!gate) {
      await this.prisma.refreshToken.create({ data });
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      await gate(tx, issued);
      await tx.refreshToken.create({ data });
    });
  }

  /**
   * Refresh access token using refresh token: rotation, theft detection and
   * the reuse grace (refresh-grant.ts).
   */
  // eslint-disable-next-line max-params -- the established (token, clientId, client) call shape, plus the request's proof
  async refreshAccessToken(
    refreshTokenValue: string,
    clientId: string,
    client?: RefreshBoundClient & LifetimeClient,
    proof?: RefreshProof,
  ): Promise<IssuedTokens> {
    return this.refreshGrant.refresh(refreshTokenValue, { clientId, client, proof });
  }

  /**
   * Revoke refresh token (RFC 7009).
   * O(1) lookup via tokenLookup. Silently no-ops if the token is unknown,
   * already revoked, or for a different client — per spec.
   */
  async revokeToken(token: string, clientId: string): Promise<void> {
    const tokenLookup = hashRefreshToken(token, this.getRefreshTokenSecret());
    const row = await this.prisma.refreshToken.findFirst({
      where: { tokenLookup, clientId },
      select: { id: true, rotatedFrom: true, companyId: true, user: { select: { did: true } } },
    });
    await this.prisma.refreshToken.updateMany({
      where: { tokenLookup, clientId, revoked: false },
      data: { revoked: true, revokedAt: new Date() },
    });
    if (row) {
      await this.prisma.refreshToken.updateMany({
        where: { ...keptPairsAround(row), clientId },
        data: ERASED_REPLAY,
      });
    }
    if (row) await this.signalTokenRevoked(row.user?.did, row.companyId);
    if (row) emitSecurityEvent({ event: 'token.revoked', clientId, actor: { kind: 'machine', clientId } });
  }

  /**
   * CAEP token-claims-change (token-revoked) signal (fire-and-forget) so
   * subscribed receivers can drop the revoked token. No-op without SSF.
   */
  private async signalTokenRevoked(
    did: string | undefined,
    companyId: string | null,
  ): Promise<void> {
    if (!this.ssf || !did) return;
    await this.ssf.emit({
      eventType: CAEP_EVENTS.tokenClaimsChange,
      subject: did,
      companyId,
    });
  }
}
