import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { setAccountMetadataKey } from '../identity/user-metadata';
import { secondFactorKeys } from '../identity/second-factor-keys';
import { changeWithSecurityEvents } from '../security-events/must-write';
import { AccountStateService } from './account-state.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An operator takes two-factor off an account whose holder lost both the
 * authenticator and the backup codes. Nothing the holder can do without a
 * second factor reaches this: a password reset changes the password and
 * still ends at the second step.
 *
 * The secret and the backup codes are removed, every session and refresh
 * token of the account ends (whoever was signed in signs in again, now with
 * one factor, and should set two-factor up anew), and the change is written
 * with its security event in one transaction (must-write.ts): operator,
 * account and reason are on the record, or the reset did not happen.
 */
@Injectable()
export class TwoFactorResetService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly accountState: AccountStateService,
    @Optional() private readonly audit?: OAuthAuditService,
  ) {}

  async reset(
    userId: string,
    by: { actor?: string | null; reason?: string | null } = {},
  ): Promise<{ reset: true; refreshTokensRevoked: number }> {
    if (!UUID.test(userId)) throw new BadRequestException('Invalid user id');
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, did: true, twoFactorEnabled: true, twoFactorSecret: true },
    });
    if (!user) throw new NotFoundException('User not found');
    if (!user.twoFactorEnabled && !user.twoFactorSecret) {
      throw new BadRequestException('Two-factor is not set up on this account');
    }

    const ended = await changeWithSecurityEvents(
      this.prisma,
      async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: { twoFactorEnabled: false, twoFactorSecret: null },
        });
        await setAccountMetadataKey(tx, userId, { key: 'backupCodes', value: [] });
        return this.accountState.endSessions(userId, tx);
      },
      (sessions) => ({
        event: 'credential.changed',
        kind: 'totp',
        subjectUserId: userId,
        actor: { kind: 'operator', userId: by.actor ?? null },
        details: {
          sub: user.did,
          action: 'reset_by_operator',
          wasEnabled: user.twoFactorEnabled,
          reason: by.reason ?? null,
          ...sessions,
        },
      }),
    );
    // Wrong codes counted against the factor that is gone do not hold the next one.
    for (const key of secondFactorKeys(userId)) await this.redis.del(key);
    await this.audit?.recordRow({
      event: 'admin.user.two_factor_reset',
      sub: user.did,
      success: true,
      metadata: { userId, actor: by.actor ?? null, reason: by.reason ?? null, ...ended },
    });
    return { reset: true, refreshTokensRevoked: ended.refreshTokensRevoked };
  }
}
