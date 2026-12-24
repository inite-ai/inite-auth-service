import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { ERASED_REPLAY, keptPairsIn } from '../oauth/refresh-grace';
import { cutSessions } from '../auth/session/session-cutoff';
import { BANNED_HASH_PREFIX, hasBanMarker, isAccountDisabled, isAdministrativeLock } from './account-state';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every mailed capability an account can hold, cleared when access ends. */
const NO_MAILED_TOKENS = {
  passwordResetToken: null,
  passwordResetExpires: null,
  passwordResetOAuthParams: Prisma.DbNull,
  emailVerificationToken: null,
  emailVerificationExpires: null,
  pendingEmail: null,
  pendingEmailTokenHash: null,
  pendingEmailExpires: null,
} as const;

export interface AccountActor {
  /** DID or client id of the operator, for the audit row. */
  actor?: string | null;
  reason?: string | null;
}

/**
 * The one place an account's access is ended or given back.
 *
 * `disable` and `enable` are operator actions (admin API). `endSessions` is
 * what a password reset, a password change and an e-mail change call: the
 * account stays usable, everything signed in before the change is not.
 */
@Injectable()
export class AccountStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly audit?: OAuthAuditService,
  ) {}

  /**
   * End what is signed in as this account: refresh tokens (and the pair the
   * reuse grace kept), sign-in links, and every browser session
   * (session-cutoff.ts). Access tokens already issued run out on their own.
   */
  async endSessions(userId: string): Promise<{ refreshTokensRevoked: number }> {
    const now = new Date();
    const revoked = await this.prisma.refreshToken.updateMany({
      where: { userId, revoked: false },
      data: { revoked: true, revokedAt: now },
    });
    await this.prisma.refreshToken.updateMany({ where: keptPairsIn({ userId }), data: ERASED_REPLAY });
    await this.prisma.magicLink.deleteMany({ where: { userId } });
    await cutSessions(this.redis, userId, now.getTime());
    return { refreshTokensRevoked: revoked.count };
  }

  /** `endSessions`, and the account's agents: a disabled account acts through nothing. */
  async endAccess(userId: string): Promise<{ refreshTokensRevoked: number }> {
    const ended = await this.endSessions(userId);
    await this.prisma.agent.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return ended;
  }

  async disable(userId: string, by: AccountActor = {}): Promise<{ disabledAt: string }> {
    const user = await this.load(userId);
    const disabledAt = user.disabledAt ?? new Date();
    await this.prisma.user.update({
      where: { id: userId },
      data: { disabledAt, disabledReason: by.reason?.slice(0, 500) ?? user.disabledReason, ...NO_MAILED_TOKENS },
    });
    const ended = await this.endAccess(userId);
    await this.audit?.record({
      event: 'admin.user.disabled',
      sub: user.did,
      success: true,
      metadata: { userId, actor: by.actor ?? null, reason: by.reason ?? null, ...ended },
    });
    return { disabledAt: disabledAt.toISOString() };
  }

  /**
   * Give the account back. Clears every marker `isAccountDisabled` reads; a
   * hand-written ban marker in `passwordHash` is not a password, so the
   * account comes back without one and sets it through a mailed reset.
   */
  async enable(userId: string, by: AccountActor = {}): Promise<{ enabled: true }> {
    const user = await this.load(userId);
    if (!isAccountDisabled(user)) throw new BadRequestException('The account is not disabled');
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        disabledAt: null,
        disabledReason: null,
        ...(isAdministrativeLock(user) ? { lockoutUntil: null, failedLoginCount: 0 } : {}),
        ...(hasBanMarker(user) ? { passwordHash: null } : {}),
      },
    });
    await this.audit?.record({
      event: 'admin.user.enabled',
      sub: user.did,
      success: true,
      metadata: {
        userId,
        actor: by.actor ?? null,
        reason: by.reason ?? null,
        hadBanMarker: hasBanMarker(user),
        previousReason: user.disabledReason,
      },
    });
    return { enabled: true };
  }

  private async load(userId: string) {
    if (!UUID.test(userId)) throw new BadRequestException('Invalid user id');
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        did: true,
        disabledAt: true,
        disabledReason: true,
        passwordHash: true,
        lockoutUntil: true,
        failedLoginCount: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }
}

export { BANNED_HASH_PREFIX };
