import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../common/settings/settings.service';
import { settingDef } from '../common/settings/settings.registry';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { SsfEmitterService } from '../ssf/ssf-emitter.service';
import { CAEP_EVENTS } from '../ssf/caep-event-types';
import { ACCOUNT_STATE_SELECT, BANNED_HASH_PREFIX, isAccountDisabled } from './account-state';

/** The one name the removal of unverified accounts is logged under. */
export const UNVERIFIED_PRUNE_EVENT = 'account.unverified.prune';

const HOUR_MS = 60 * 60 * 1000;
/** One run removes at most this many; the next hour takes the rest. */
const BATCH = 500;

/**
 * Accounts whose address nobody ever proved.
 *
 * Anybody can start a password sign-up with an address that is not theirs.
 * The account that leaves behind can do nothing (verified-email.ts), but it
 * occupies the address. Two things end it: time (the hourly run below) and
 * the person at the mailbox saying it was not them (`removePending`).
 *
 * An account an operator disabled is never removed by either: it is the
 * record of why it was disabled.
 */
@Injectable()
export class UnverifiedAccountsService {
  private readonly logger = new Logger(UnverifiedAccountsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Optional() private readonly audit?: OAuthAuditService,
  ) {}

  // Property injection, as in AccountStateService: unit fixtures build this without it.
  @Optional() @Inject(SsfEmitterService) private readonly ssf?: SsfEmitterService;

  /**
   * What the hourly run may remove: never verified, older than the TTL, not
   * disabled in any of the three ways account-state.ts reads, and with
   * nothing on it that somebody could have earned or been given: no
   * membership, no token of any kind, no consent, no agent, no passkey,
   * wallet or linked sign-in. An account without an address (wallet,
   * Telegram) is not an unverified e-mail account and is never matched.
   */
  staleWhere(now: Date = new Date()): Prisma.UserWhereInput {
    return {
      emailVerified: false,
      email: { not: null },
      createdAt: { lt: new Date(now.getTime() - this.ttlHours() * HOUR_MS) },
      disabledAt: null,
      AND: [
        { OR: [{ passwordHash: null }, { NOT: { passwordHash: { startsWith: BANNED_HASH_PREFIX } } }] },
        // Any running lock, the wrong-password backoff included: it ends within a day.
        { OR: [{ lockoutUntil: null }, { lockoutUntil: { lt: now } }] },
      ],
      memberships: { none: {} },
      refreshTokens: { none: {} },
      authorizationCodes: { none: {} },
      apiKeys: { none: {} },
      oauthConsents: { none: {} },
      agents: { none: {} },
      passkeys: { none: {} },
      wallets: { none: {} },
      oauthIdentities: { none: {} },
    };
  }

  /**
   * Once an hour. With UNVERIFIED_ACCOUNT_PRUNE_ENABLED off (the default)
   * it only counts and logs, so an operator can read what turning it on
   * would remove before anything is removed.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async prune(now: Date = new Date()): Promise<{ dryRun: boolean; count: number }> {
    const where = this.staleWhere(now);
    const ttlHours = this.ttlHours();
    if (!this.settings.flag('UNVERIFIED_ACCOUNT_PRUNE_ENABLED')) {
      const count = await this.prisma.user.count({ where });
      this.logger.log(`${UNVERIFIED_PRUNE_EVENT} ${JSON.stringify({ dryRun: true, count, ttlHours })}`);
      return { dryRun: true, count };
    }
    const stale = await this.prisma.user.findMany({ where, select: { id: true }, take: BATCH });
    if (stale.length === 0) return { dryRun: false, count: 0 };
    // The conditions again, with the ids: an account verified or disabled
    // since the read above is left alone.
    const { count } = await this.prisma.user.deleteMany({
      where: { AND: [where, { id: { in: stale.map((u) => u.id) } }] },
    });
    this.logger.log(`${UNVERIFIED_PRUNE_EVENT} ${JSON.stringify({ dryRun: false, count, ttlHours })}`);
    await this.audit?.record({
      event: UNVERIFIED_PRUNE_EVENT,
      success: true,
      metadata: { count, ttlHours },
    });
    return { dryRun: false, count };
  }

  /**
   * The person at the mailbox said the sign-up was not theirs: the account
   * that was waiting for this address goes, whatever its age. A verified
   * account is not touched, and neither is a disabled one. Returns whether
   * an account was removed.
   */
  async removePending(email: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, did: true, emailVerified: true, ...ACCOUNT_STATE_SELECT },
    });
    if (!user || user.emailVerified || isAccountDisabled(user)) return false;
    const { count } = await this.prisma.user.deleteMany({
      where: { id: user.id, emailVerified: false, disabledAt: null },
    });
    if (count !== 1) return false;
    // With REQUIRE_VERIFIED_EMAIL off such an account may have reached a
    // relying party; it is told the account is gone, as on any deletion.
    try {
      await this.ssf?.emit({ eventType: CAEP_EVENTS.accountPurged, subject: user.did, claims: { reason: 'not_me' } });
    } catch (error: unknown) {
      this.logger.warn(`account-purged event not queued: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    await this.audit?.record({
      event: 'account.unverified.removed',
      sub: user.did,
      success: true,
      metadata: { userId: user.id, reason: 'not_me' },
    });
    return true;
  }

  private ttlHours(): number {
    const fallback = Number(settingDef('UNVERIFIED_ACCOUNT_TTL_HOURS')?.default ?? 72);
    const raw = this.settings.value('UNVERIFIED_ACCOUNT_TTL_HOURS').trim();
    const hours = /^\d+$/.test(raw) ? Number(raw) : fallback;
    // 0 would remove an account the moment it is created.
    return hours >= 1 ? hours : fallback;
  }
}
