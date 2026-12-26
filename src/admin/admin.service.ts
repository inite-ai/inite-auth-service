import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { BackchannelLogoutService } from '../oauth/backchannel-logout.service';
import { LoggerService } from '../common/logger.service';
import { swallow } from '../common/fire-and-forget';
import { stripUserSecrets } from '../common/sanitize';
import { adminTier } from './admin-scope';
import { assertNotLastSuperadmin } from './last-superadmin';
import { AdminClientsService } from './admin-clients.service';
import { SsfEmitterService } from '../ssf/ssf-emitter.service';
import { ERASED_REPLAY, keptPairsIn } from '../oauth/refresh-grace';
import { CAEP_EVENTS } from '../ssf/caep-event-types';
import { AccountStateService } from '../account/account-state.service';
import { changeWithSecurityEvents } from '../security-events/must-write';
import { emailToStore } from '../common/email-identity';
import {
  accountDeleted,
  rolesChanged,
  rolesOf,
  sessionsRevoked,
  userUpdated,
} from './admin-user-events';

const tierOf = (u: { metadata: unknown }) =>
  adminTier(u.metadata as Record<string, unknown> | null);

@Injectable()
export class AdminService {
  private readonly logger = new LoggerService();

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly clients: AdminClientsService,
    @Optional() private readonly audit?: OAuthAuditService,
    @Optional() private readonly backchannelLogout?: BackchannelLogoutService,
    @Optional() private readonly ssf?: SsfEmitterService,
    @Optional() private readonly accountState?: AccountStateService,
  ) {}

  // ==================== Users ====================

  async getAllUsers(page = 1, limit = 50) {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        skip: (page - 1) * safeLimit,
        take: safeLimit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.user.count(),
    ]);

    return {
      users: users.map((u) => ({ ...stripUserSecrets(u), adminTier: tierOf(u) })),
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    };
  }

  async getUserById(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return null;

    const [passkeys, wallets, activeSessions] = await Promise.all([
      this.prisma.passkey.findMany({
        where: { userId },
        select: { id: true, credentialId: true, deviceName: true, createdAt: true, lastUsedAt: true },
      }),
      this.prisma.wallet.findMany({
        where: { userId },
        select: { id: true, address: true, chain: true, linkedAt: true },
      }),
      this.prisma.refreshToken.count({
        where: { userId, revoked: false },
      }),
    ]);

    return {
      ...stripUserSecrets(user),
      adminTier: tierOf(user),
      passkeys,
      wallets,
      stats: {
        activeSessions,
        totalPasskeys: passkeys.length,
        totalWallets: wallets.length,
      },
    };
  }

  async updateUser(
    userId: string,
    data: Partial<{
      name: string;
      email: string;
      emailVerified: boolean;
      bio: string;
      location: string;
      profession: string;
      metadata: Record<string, unknown>;
    }>,
    actor?: string | null,
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return null;

    // Explicit allow-list of admin-editable columns — mirrors the previous
    // `allowedFields` guard so no other field can be written via this path.
    const updateData: Prisma.UserUpdateInput = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.email !== undefined) updateData.email = await emailToStore(this.prisma, data.email, user);
    if (data.emailVerified !== undefined) updateData.emailVerified = data.emailVerified;
    if (data.bio !== undefined) updateData.bio = data.bio;
    if (data.location !== undefined) updateData.location = data.location;
    if (data.profession !== undefined) updateData.profession = data.profession;

    const metadata =
      data.metadata === undefined
        ? (user.metadata as Record<string, unknown> | null)
        : { ...(user.metadata as Record<string, unknown>), ...data.metadata };
    if (data.metadata !== undefined) updateData.metadata = metadata as Prisma.InputJsonValue;
    await assertNotLastSuperadmin(this.prisma, user, {
      metadata,
      emailVerified: data.emailVerified ?? user.emailVerified,
      disabledAt: user.disabledAt,
    });

    const updated = await changeWithSecurityEvents(
      this.prisma,
      (tx) => tx.user.update({ where: { id: userId }, data: updateData }),
      () => userUpdated(user, data, { userId, actor, written: Object.keys(updateData) }),
    );
    return stripUserSecrets(updated);
  }

  /** The platform roles of an account, written with the event that names the old and the new. */
  async updateUserRoles(userId: string, roles: string[], actor?: string | null) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return null;

    await assertNotLastSuperadmin(this.prisma, user, { ...user, metadata: { roles } });
    const updated = await changeWithSecurityEvents(
      this.prisma,
      (tx) =>
        tx.user.update({
          where: { id: userId },
          data: {
            metadata: {
              ...(user.metadata as Record<string, unknown>),
              roles,
              isAdmin: roles.includes('admin'),
            } as Prisma.InputJsonValue,
          },
        }),
      () => rolesChanged({ userId, actor }, { sub: user.did, old: rolesOf(user.metadata), new: roles }),
    );
    return stripUserSecrets(updated);
  }

  async deleteUser(userId: string, actor?: string | null) {
    // The DID is the `sub` every relying party knows the user by, and it is
    // gone with the row — read it first.
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, did: true, metadata: true, emailVerified: true, disabledAt: true },
    });
    if (user) await assertNotLastSuperadmin(this.prisma, user, null);
    // Cascade delete handles related records
    await changeWithSecurityEvents(
      this.prisma,
      (tx) => tx.user.delete({ where: { id: userId } }),
      () => accountDeleted({ userId, actor }, user?.did),
    );
    if (user?.did) {
      await this.ssf?.emit({
        eventType: CAEP_EVENTS.accountPurged,
        subject: user.did,
        claims: { reason: 'admin_delete' },
      });
    }
    return { success: true };
  }

  /**
   * Emergency kick: invalidate every active refresh token for the
   * user, set a 24h lockout so /password/login refuses while the
   * incident is resolved, and best-effort fan out a back-channel
   * logout to every RP that registered one.
   *
   * Active access tokens already minted live until their (short)
   * expiry — typically 10 minutes. Anything longer-lived for this
   * user requires a fresh refresh, which is now revoked, so the
   * user can't reauthenticate by token alone.
   *
   * Use cases: password leak, lost device, account compromise.
   */
  async revokeAllUserSessions(
    userId: string,
    opts: { reason?: string; lockoutHours?: number; actor?: string | null } = {},
  ): Promise<{
    success: true;
    refreshTokensRevoked: number;
    lockoutUntil: string;
    backchannelLogoutRecipients: number;
  }> {
    // Postgres rejects non-UUID strings on this column — surface a 400
    // instead of letting Prisma throw a 500 from inside findUnique.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
      throw new BadRequestException(`Invalid userId — not a UUID: ${userId}`);
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, did: true, email: true },
    });
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    const now = new Date();
    const lockoutHours = Math.min(Math.max(opts.lockoutHours ?? 24, 0), 24 * 7);
    const lockoutUntil = new Date(now.getTime() + lockoutHours * 60 * 60 * 1000);

    // 1) Revoke every active refresh token (one statement, across all
    //    clients), 2) lock the account so password login cannot reissue at
    //    once: the timing-equaliser checks the lock before bcrypt. A lock set
    //    here is an administrative one: until it lapses the account is
    //    refused on every sign-in method (account-state.ts), and its browser
    //    sessions, sign-in links and agents end with the refresh tokens.
    //    All of it is one transaction with the security event
    //    (must-write.ts): a kick that cannot be recorded is not made.
    const accountState = this.accountState;
    const revoked = await changeWithSecurityEvents(
      this.prisma,
      async (tx) => {
        const tokens = await tx.refreshToken.updateMany({
          where: { userId, revoked: false },
          data: { revoked: true, revokedAt: now },
        });
        await tx.refreshToken.updateMany({ where: keptPairsIn({ userId }), data: ERASED_REPLAY });
        await tx.user.update({
          where: { id: userId },
          data: { lockoutUntil, failedLoginCount: 0 },
        });
        await accountState?.endAccess(userId, tx);
        return tokens;
      },
      (tokens) =>
        sessionsRevoked(
          { userId, actor: opts.actor },
          {
            sub: user.did,
            refreshTokensRevoked: tokens.count,
            lockoutHours,
            lockoutUntil: lockoutUntil.toISOString(),
            reason: opts.reason ?? null,
          },
        ),
    );

    // 3) Best-effort back-channel logout fan-out. Bounded by the
    //    service's per-RP timeout so a slow RP can't tail-latency
    //    the admin response.
    let bclRecipients = 0;
    if (this.backchannelLogout && user.did) {
      try {
        bclRecipients = await this.backchannelLogout.fanOut({
          userDid: user.did,
        });
      } catch {
        bclRecipients = 0;
      }
    }

    // 4) The audit-trail row; the security event is written with the change.
    this.audit
      ?.recordRow({
        event: 'admin.user.sessions_revoked',
        sub: user.did,
        success: true,
        metadata: {
          userId,
          email: user.email,
          refreshTokensRevoked: revoked.count,
          lockoutHours,
          lockoutUntil: lockoutUntil.toISOString(),
          backchannelRecipients: bclRecipients,
          reason: opts.reason ?? null,
        },
      })
      .catch(swallow(this.logger, 'audit admin.user.sessions_revoked'));

    return {
      success: true,
      refreshTokensRevoked: revoked.count,
      lockoutUntil: lockoutUntil.toISOString(),
      backchannelLogoutRecipients: bclRecipients,
    };
  }

  // ==================== OAuth Clients (delegated to AdminClientsService) ====================

  getAllOAuthClients() {
    return this.clients.getAllOAuthClients();
  }

  getOAuthClientById(clientId: string) {
    return this.clients.getOAuthClientById(clientId);
  }

  createOAuthClient(data: Parameters<AdminClientsService['createOAuthClient']>[0]) {
    return this.clients.createOAuthClient(data);
  }

  updateOAuthClient(
    clientId: string,
    data: Parameters<AdminClientsService['updateOAuthClient']>[1],
  ) {
    return this.clients.updateOAuthClient(clientId, data);
  }

  rotateClientSecret(
    clientId: string,
    opts: { graceWindowSeconds?: number; force?: boolean } = {},
  ) {
    return this.clients.rotateClientSecret(clientId, opts);
  }

  deleteOAuthClient(clientId: string) {
    return this.clients.deleteOAuthClient(clientId);
  }

  // ==================== Stats ====================

  async getStats() {
    const [totalUsers, totalClients, totalPasskeys, totalWallets, activeTokens, recentUsers] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.oAuthClient.count(),
      this.prisma.passkey.count(),
      this.prisma.wallet.count(),
      this.prisma.refreshToken.count({ where: { revoked: false } }),
      this.prisma.user.count({
        where: {
          createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
        },
      }),
    ]);

    return {
      totalUsers,
      totalClients,
      totalPasskeys,
      totalWallets,
      activeTokens,
      recentUsers,
    };
  }
}
