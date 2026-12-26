import { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { SettingsService } from '../common/settings/settings.service';
import type { OAuthAuditService, AuditEventInput } from '../audit/oauth-audit.service';
import type { FieldCrypto } from '../common/field-crypto';
import { currentDeviceMetadata } from '../common/device-metadata';
import {
  familyEnd,
  familyStart,
  replayFromSameDevice,
  type LifetimeClient,
} from './refresh-lifetime';
import type { AuthorizationDetail } from './contracts/authorization-detail';
import type { GenerateTokensInput } from './oauth-token-issuer.service';
import type { IssuedTokens } from './token-support';
import { hashRefreshToken } from './refresh-token-secret';
import { deadRefreshToken, refreshBounds, type RefreshBoundClient } from './refresh-bounds';
import { demoNoGrant, isDemoPersonaUser } from '../auth/demo-boundary';
import {
  canKeepPairs,
  claimRotation,
  ERASED_REPLAY,
  graceWindowMs,
  keptPairsIn,
  openReplay,
  RefreshGateRefused,
  sealReplay,
  withinGrace,
  type RefreshTokenGate,
} from './refresh-grace';
import { accountDisabledNoGrant, isAccountDisabled } from '../account/account-state';
import { RefreshBindingRefused, refreshKey, type RefreshProof } from './refresh-dpop';
import { aboutAccount, refusalRecorded, tokenRefusal } from '../security-events/token-refusal';

/** Rotated by another request, and no kept pair to answer with: refused, nothing revoked. */
const alreadyRotated = () =>
  tokenRefusal(deadRefreshToken('Refresh token already rotated'), { reason: 'refresh_rotated' });

/** A stored refresh token with its user, as the refresh grant reads it. */
type StoredRefreshToken = Prisma.RefreshTokenGetPayload<{ include: { user: true } }>;

/** What the refresh grant needs from the issuer that owns it. */
export interface RefreshGrantDeps {
  prisma: PrismaService;
  settings: SettingsService;
  secret: () => string;
  /** OAuthTokenIssuerService.generateTokens, with the insert gated. */
  issue: (input: GenerateTokensInput, gate?: RefreshTokenGate) => Promise<IssuedTokens>;
  /** CAEP token-revoked signal after a family revoke. */
  signalRevoked: (did: string | undefined, companyId: string | null) => Promise<void>;
  audit?: OAuthAuditService;
  /** Keeps a rotation's pair encrypted for the grace window; without it the grace is off. */
  fieldCrypto?: FieldCrypto;
}

/** One refresh request: who asks, and the DPoP proof it came with. */
export interface RefreshRequest {
  clientId: string;
  client?: RefreshBoundClient & LifetimeClient;
  proof?: RefreshProof;
}

/** What a replay within the grace window comes to. */
type GraceOutcome =
  | { kind: 'pair'; tokens: IssuedTokens }
  /** The child was itself rotated since: refused, nothing revoked. */
  | { kind: 'rotated' }
  /** No kept pair, or the child was revoked: the path outside the grace. */
  | { kind: 'none' };

/**
 * The refresh_token grant: rotation, theft detection (RFC 6819 §5.2.2.3)
 * and the reuse grace (RFC 9700 §4.14.2, refresh-grace.ts). Split out of
 * OAuthTokenIssuerService to keep both within the size gate; the issuer
 * builds it and remains the one entry point (refreshAccessToken).
 */
export class RefreshGrant {
  // The issuer's log context, which operators already search for theft warnings.
  private readonly logger = new Logger('OAuthTokenIssuerService');

  /** Can a rotation's pair be kept at all (FIELD_ENCRYPTION_KEY set)? Without it the grace is off. */
  private readonly graceOn: boolean;

  constructor(private readonly deps: RefreshGrantDeps) {
    this.graceOn = canKeepPairs(deps.fieldCrypto);
  }

  /**
   * - Lookup is O(1) via the unique tokenLookup index (HMAC-SHA256 of the
   *   raw token under the server's secret). Knowing the HMAC value proves
   *   the token was minted by this server, so HMAC match is enough — no
   *   separate verification step needed.
   * - If a token is presented that exists but is already REVOKED, treat
   *   it as theft (the legitimate user already rotated past it) and
   *   revoke the entire refresh-token family for that user+client. This
   *   is RFC 6819 §5.2.2.3 behavior. The one exception is a replay by the
   *   same client within REFRESH_REUSE_GRACE of the rotation: it gets the
   *   same pair the rotation returned, while that child is still live.
   * - With the client row, held to the authorization_code rule (refresh-bounds.ts).
   */
  async refresh(refreshTokenValue: string, request: RefreshRequest): Promise<IssuedTokens> {
    const { clientId } = request;
    const tokenLookup = hashRefreshToken(refreshTokenValue, this.deps.secret());

    const matchedToken = await this.deps.prisma.refreshToken.findUnique({
      where: { tokenLookup },
      include: { user: true },
    });

    // Another client's token is refused before any grace or theft logic.
    if (!matchedToken) throw deadRefreshToken('Invalid refresh token');
    if (matchedToken.clientId !== clientId) {
      throw tokenRefusal(deadRefreshToken('Invalid refresh token'), {
        reason: 'client_mismatch',
        userId: matchedToken.userId,
      });
    }
    return this.refreshFound(matchedToken, request).catch(aboutAccount(matchedToken.userId));
  }

  /** The token is this client's: the account checks, the binding, then rotation or replay. */
  private async refreshFound(
    matchedToken: StoredRefreshToken,
    request: RefreshRequest,
  ): Promise<IssuedTokens> {
    const { client } = request;
    // Before the replay path, which answers a kept pair without the issuer:
    // a demo persona's refresh token is dead, whenever it was stored.
    if (isDemoPersonaUser(matchedToken.user)) throw demoNoGrant();
    // Likewise for a disabled account: the kept pair of the reuse grace is
    // not handed out again either.
    if (isAccountDisabled(matchedToken.user)) throw accountDisabledNoGrant();

    // RFC 9449 §5, before the replay path: a kept pair of a bound family is
    // handed out only to the holder of its key, like any rotation.
    const dpopJkt = await this.provenKey(matchedToken, request.proof);

    if (matchedToken.revoked) return this.replayed(matchedToken, client);

    if (matchedToken.expiresAt < new Date()) {
      throw tokenRefusal(deadRefreshToken('Refresh token expired'), { reason: 'token_expired' });
    }
    // The sign-in behind this family is older than the ceiling: it ends
    // here, however recently it was refreshed (refresh-lifetime.ts).
    if (familyEnd(this.deps.settings, client, familyStart(matchedToken)) < new Date()) {
      await this.deps.prisma.refreshToken.updateMany({
        where: { id: matchedToken.id, revoked: false },
        data: { revoked: true, revokedAt: new Date() },
      });
      throw tokenRefusal(deadRefreshToken('Refresh token expired'), { reason: 'token_expired' });
    }

    const bounds = refreshBounds(client, matchedToken);

    // Atomically claim this rotation slot, in the transaction that inserts
    // the child and keeps the pair — a second concurrent rotate of the same
    // token loses there.
    const seal = sealReplay(this.deps.fieldCrypto, graceWindowMs(this.deps.settings));
    try {
      return await this.deps.issue(
        { ...this.rotationInput(matchedToken, bounds, client), dpopJkt },
        claimRotation(matchedToken, seal),
      );
    } catch (e) {
      if (!(e instanceof RefreshGateRefused)) throw e;
    }
    // Lost an exact race: the winner's pair is kept by now, so the loser
    // gets it like any replay within the grace — or "already rotated", as before.
    const rotated = await this.deps.prisma.refreshToken.findUnique({
      where: { id: matchedToken.id },
      include: { user: true },
    });
    const outcome = rotated ? await this.graceReuse(rotated, client) : { kind: 'none' as const };
    if (outcome.kind === 'pair') return outcome.tokens;
    throw alreadyRotated();
  }

  /** The DPoP key this refresh carries on; a refused binding is audited (refresh-dpop.ts). */
  private async provenKey(
    token: StoredRefreshToken,
    proof: RefreshProof | undefined,
  ): Promise<string | undefined> {
    try {
      return refreshKey(token, proof);
    } catch (e) {
      if (!(e instanceof RefreshBindingRefused)) throw e;
      await this.auditReuse(token, {
        event: 'token.failed.dpop_binding',
        success: false,
        errorMessage: `dpop:${e.reason}`,
        metadata: { reason: e.reason },
      });
      throw refusalRecorded(e.response);
    }
  }

  /** The grant a rotated refresh token carries over. */
  private rotationInput(
    token: StoredRefreshToken,
    bounds: { scope: string; resource: string | undefined },
    client?: LifetimeClient,
  ): GenerateTokensInput {
    const startedAt = familyStart(token);
    return {
      // The family keeps counting from the sign-in, not from this rotation.
      family: { startedAt, endsAt: familyEnd(this.deps.settings, client, startedAt) },
      user: token.user,
      clientId: token.clientId,
      scope: bounds.scope,
      rotatedFrom: token.id,
      tenant: token.companyId,
      nonce: token.nonce ?? undefined,
      // The passkey ceremony's time rides along, so the operator rule can
      // tell when it has aged out (operator-grant.ts).
      // So does the time of the sign-in: a refreshed ID token states the
      // same `auth_time`, never the time of the refresh (OIDC Core §12.2).
      authnContext: { amr: token.amr ?? [], passkeyAt: token.passkeyAuthAt, authTime: token.authTime },
      // RFC 8707: a token bound to a resource stays bound after rotation.
      audience: bounds.resource,
      // RFC 9396: carry the grant across rotation.
      authorizationDetails:
        (token.authorizationDetails as AuthorizationDetail[] | null) ?? undefined,
    };
  }

  /** A revoked token presented: the kept pair, a plain refusal, or the theft branch. */
  private async replayed(token: StoredRefreshToken, client?: LifetimeClient): Promise<IssuedTokens> {
    const outcome = await this.graceReuse(token, client);
    if (outcome.kind === 'pair') return outcome.tokens;
    if (outcome.kind === 'rotated') {
      this.logger.warn(
        `Refresh token replayed within grace after its child was rotated — refused, nothing revoked, for user=${token.userId} client=${token.clientId}`,
      );
      throw alreadyRotated();
    }

    this.logger.warn(
      `Revoked refresh token replayed — possible theft. Revoking family for user=${token.userId} client=${token.clientId}`,
    );
    const where = { userId: token.userId, clientId: token.clientId };
    await this.deps.prisma.refreshToken.updateMany({
      where: { ...where, revoked: false },
      data: { revoked: true, revokedAt: new Date() },
    });
    // No kept pair outlives a theft verdict (refresh-grace.ts keptPairsIn).
    await this.deps.prisma.refreshToken.updateMany({
      where: keptPairsIn(where),
      data: ERASED_REPLAY,
    });
    await this.auditReuse(token, {
      event: 'token.failed.refresh_reuse',
      success: false,
      errorMessage: 'Refresh token revoked',
    });
    await this.deps.signalRevoked(token.user?.did, token.companyId);
    // `token.refresh.reuse_detected`, from the audit above, is its event.
    throw refusalRecorded(deadRefreshToken('Refresh token revoked'));
  }

  /**
   * Within REFRESH_REUSE_GRACE of the rotation, the pair the rotation
   * returned — only while its child is still live. The child is checked
   * with a conditional update, so a family revoke that committed first wins.
   */
  private async graceReuse(token: StoredRefreshToken, client?: LifetimeClient): Promise<GraceOutcome> {
    // A public client's replay only from where the rotation came from
    // (asked only when there is a grace to give).
    const open = this.graceOn && withinGrace(token, graceWindowMs(this.deps.settings), new Date());
    if (open && !(await this.sameDeviceAsRotation(token, client))) return { kind: 'none' };
    return this.keptPair(token);
  }

  private async keptPair(token: StoredRefreshToken): Promise<GraceOutcome> {
    const now = new Date();
    if (token.graceReplay && token.graceReplayUntil && token.graceReplayUntil <= now) {
      // Read after its window: erase it now rather than at the next cleanup.
      await this.deps.prisma.refreshToken.updateMany({
        where: keptPairsIn({ id: token.id }),
        data: ERASED_REPLAY,
      });
    }
    if (!this.graceOn || !withinGrace(token, graceWindowMs(this.deps.settings), now)) {
      return { kind: 'none' };
    }
    const child = await this.childState(token, now);
    if (child.state === 'rotated') return { kind: 'rotated' };
    if (child.state !== 'live') return { kind: 'none' };
    // Only for a live child. Its kept copy is erased once the child rotates
    // (claimRotation), which is why a rotated child is told apart above.
    const tokens = openReplay(this.deps.fieldCrypto, token, now);
    if (!tokens) return { kind: 'none' };
    const ageMs = now.getTime() - (token.revokedAt?.getTime() ?? now.getTime());
    this.logger.warn(
      `Refresh token replayed within grace (age=${ageMs}ms) — returned the rotation's pair for user=${token.userId} client=${token.clientId}`,
    );
    await this.auditReuse(token, {
      event: 'token.refreshed.grace_reuse',
      success: true,
      scopes: tokens.scope ? tokens.scope.split(' ') : [],
      metadata: { ageMs, childRefreshTokenId: child.id },
    });
    return { kind: 'pair', tokens };
  }

  /**
   * The rotation child of a revoked token: live (checked with a conditional
   * update, so a family revoke that committed first wins), rotated (revoked,
   * with a child of its own), or gone (none, or revoked without a child).
   */
  private async childState(
    token: StoredRefreshToken,
    now: Date,
  ): Promise<{ state: 'live'; id: string } | { state: 'rotated' | 'gone' }> {
    const scope = { userId: token.userId, clientId: token.clientId };
    const child = await this.deps.prisma.refreshToken.findFirst({
      where: { ...scope, rotatedFrom: token.id },
      select: { id: true },
    });
    if (!child) return { state: 'gone' };
    const live = await this.deps.prisma.refreshToken.updateMany({
      where: { id: child.id, revoked: false, expiresAt: { gt: now } },
      data: { lastUsedAt: now },
    });
    if (live.count === 1) return { state: 'live', id: child.id };
    const grandchild = await this.deps.prisma.refreshToken.count({
      where: { ...scope, rotatedFrom: child.id },
    });
    return { state: grandchild > 0 ? 'rotated' : 'gone' };
  }

  private async sameDeviceAsRotation(
    token: StoredRefreshToken,
    client?: LifetimeClient,
  ): Promise<boolean> {
    if (client && client.isPublic !== true) return true;
    const rotation = await this.deps.prisma.refreshToken.findFirst({
      where: { userId: token.userId, clientId: token.clientId, rotatedFrom: token.id },
      select: { ip: true, userAgent: true },
    });
    return replayFromSameDevice(client, rotation, currentDeviceMetadata());
  }

  /** Audit a refresh-token replay (ids only — never a token value). */
  private async auditReuse(
    token: StoredRefreshToken,
    entry: Pick<AuditEventInput, 'event' | 'success' | 'errorMessage' | 'scopes' | 'metadata'>,
  ): Promise<void> {
    await this.deps.audit?.record({
      ...entry,
      clientId: token.clientId,
      companyId: token.companyId,
      sub: token.user?.did ?? null,
      principal: { userId: token.userId },
      ...currentDeviceMetadata(),
      metadata: { ...entry.metadata, refreshTokenId: token.id },
    });
  }
}
