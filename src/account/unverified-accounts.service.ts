import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../common/settings/settings.service';
import { settingDef } from '../common/settings/settings.registry';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { SsfEmitterService } from '../ssf/ssf-emitter.service';
import { CAEP_EVENTS } from '../ssf/caep-event-types';
import { domainList, domainOrParentIn, emailDomain } from '../common/signup/disposable-email';
import { registrableDomain } from '../common/signup/registrable-domain';
import { ACCOUNT_STATE_SELECT, BANNED_HASH_PREFIX, isAccountDisabled } from './account-state';
import { emailRequiredSince, VOUCHED_IDENTITY } from '../auth/email-required';
import { findUserByEmail } from '../common/email-identity';

/** The one name the removal of unverified accounts is logged under. */
export const UNVERIFIED_PRUNE_EVENT = 'account.unverified.prune';
/** And the removal of accounts that never added an address. */
export const UNATTACHED_PRUNE_EVENT = 'account.unattached.prune';

const HOUR_MS = 60 * 60 * 1000;
/** One run removes at most this many; the next hour takes the rest. */
const BATCH = 500;
/** One sign-up removes at most this many older ones at its domain. */
const DISPLACE_BATCH = 50;

/** Nothing on the account that somebody could have earned or been given. */
const NOTHING_GRANTED = {
  memberships: { none: {} },
  refreshTokens: { none: {} },
  authorizationCodes: { none: {} },
  apiKeys: { none: {} },
  oauthConsents: { none: {} },
  agents: { none: {} },
} satisfies Prisma.UserWhereInput;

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
      ...this.pendingWithNothingOn(now),
      createdAt: { lt: new Date(now.getTime() - this.ttlHours() * HOUR_MS) },
    };
  }

  /** An unverified e-mail account, not disabled, with nothing on it somebody could have earned or been given. */
  private pendingWithNothingOn(now: Date): Prisma.UserWhereInput {
    return {
      emailVerified: false,
      email: { not: null },
      ...this.notDisabled(now),
      ...NOTHING_GRANTED,
      passkeys: { none: {} },
      wallets: { none: {} },
      oauthIdentities: { none: {} },
    };
  }

  private notDisabled(now: Date): Prisma.UserWhereInput {
    return {
      disabledAt: null,
      AND: [
        { OR: [{ passwordHash: null }, { NOT: { passwordHash: { startsWith: BANNED_HASH_PREFIX } } }] },
        // Any running lock, the wrong-password backoff included: it ends within a day.
        { OR: [{ lockoutUntil: null }, { lockoutUntil: { lt: now } }] },
      ],
    };
  }

  /**
   * What the hourly run may remove among accounts created without an
   * address: those the e-mail requirement holds (email-required.ts: created
   * at or after its line, not signed in by an organisation's SAML and with
   * no Telegram identity), older
   * than the same TTL, not disabled, that never added an address and have
   * nothing on them but the wallet or the sign-in they were created by: no
   * membership, no token, no consent, no agent, no passkey, no password.
   * Null while the requirement is off or its line is not drawn: such an
   * account is then an ordinary one and is never removed.
   */
  unattachedWhere(now: Date = new Date()): Prisma.UserWhereInput | null {
    const since = emailRequiredSince(this.settings);
    if (!since) return null;
    return {
      email: null,
      passwordHash: null,
      disabledAt: null,
      OR: [{ lockoutUntil: null }, { lockoutUntil: { lt: now } }],
      createdAt: { gte: since, lt: new Date(now.getTime() - this.ttlHours() * HOUR_MS) },
      ...NOTHING_GRANTED,
      passkeys: { none: {} },
      oauthIdentities: { none: VOUCHED_IDENTITY },
    };
  }

  /**
   * A new sign-up (`userId`) has arrived at a domain where unverified ones
   * already wait. It is never refused for that: the domain keeps the newest
   * SIGNUP_PENDING_PER_DOMAIN_LIMIT of them and the older ones go, by the
   * same removal the person at the mailbox triggers (`removePending`), and
   * their links stop working. So an address parked on somebody's domain
   * neither accumulates nor keeps that domain's people out. Only accounts
   * the hourly run could remove are candidates (nothing on them, not
   * disabled); shared mailbox providers are not counted. Returns how many
   * were removed.
   */
  async displaceForSignup(userId: string, now: Date = new Date()): Promise<number> {
    const limit = this.pendingLimit();
    if (limit === 0) return 0;
    const arrived = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    const full = arrived?.email ? emailDomain(arrived.email) : null;
    if (!full || this.isShared(full)) return 0;
    const domain = registrableDomain(full);
    const older = await this.prisma.user.findMany({
      where: {
        AND: [
          this.pendingWithNothingOn(now),
          { id: { not: userId } },
          {
            OR: [
              { email: { endsWith: `@${domain}`, mode: 'insensitive' } },
              { email: { endsWith: `.${domain}`, mode: 'insensitive' } },
            ],
          },
        ],
      },
      select: { email: true },
      orderBy: { createdAt: 'asc' },
      take: DISPLACE_BATCH,
    });
    let removed = 0;
    // The new one is one of the `limit` kept.
    for (const old of older.slice(0, Math.max(0, older.length - limit + 1))) {
      if (old.email && (await this.removePending(old.email, 'displaced'))) removed += 1;
    }
    return removed;
  }

  private isShared(domain: string): boolean {
    const key = 'SIGNUP_SHARED_MAIL_DOMAINS';
    return domainOrParentIn(domain, domainList(this.settings.value(key, settingDef(key)?.default)));
  }

  private pendingLimit(): number {
    const key = 'SIGNUP_PENDING_PER_DOMAIN_LIMIT';
    const raw = this.settings.value(key).trim();
    return /^\d+$/.test(raw) ? Number(raw) : Number(settingDef(key)?.default ?? 0);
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
   * The same hourly run for accounts that never added an address
   * (`unattachedWhere`), under the same switch and TTL: off, it only counts
   * and logs what turning it on would remove.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async pruneUnattached(now: Date = new Date()): Promise<{ dryRun: boolean; count: number }> {
    const where = this.unattachedWhere(now);
    if (!where) return { dryRun: true, count: 0 };
    const ttlHours = this.ttlHours();
    if (!this.settings.flag('UNVERIFIED_ACCOUNT_PRUNE_ENABLED')) {
      const count = await this.prisma.user.count({ where });
      this.logger.log(`${UNATTACHED_PRUNE_EVENT} ${JSON.stringify({ dryRun: true, count, ttlHours })}`);
      return { dryRun: true, count };
    }
    const stale = await this.prisma.user.findMany({ where, select: { id: true }, take: BATCH });
    if (stale.length === 0) return { dryRun: false, count: 0 };
    // The conditions again, with the ids: an account that added an address
    // or was given something since the read above is left alone.
    const { count } = await this.prisma.user.deleteMany({
      where: { AND: [where, { id: { in: stale.map((u) => u.id) } }] },
    });
    this.logger.log(`${UNATTACHED_PRUNE_EVENT} ${JSON.stringify({ dryRun: false, count, ttlHours })}`);
    await this.audit?.record({ event: UNATTACHED_PRUNE_EVENT, success: true, metadata: { count, ttlHours } });
    return { dryRun: false, count };
  }

  /**
   * An account without an address (`userId`) asked for a verification link
   * to one. Like a sign-up it is never refused for the others waiting at
   * the domain: the domain keeps the newest SIGNUP_PENDING_PER_DOMAIN_LIMIT
   * requests of such accounts and the older ones are dropped, so their links
   * stop working. The accounts themselves stay (they sign in by their wallet
   * or Telegram and can ask again). Shared mailbox providers are not
   * counted. Returns how many requests were dropped.
   */
  async displaceForAttach(userId: string, email: string): Promise<number> {
    const limit = this.pendingLimit();
    const full = emailDomain(email);
    if (limit === 0 || !full || this.isShared(full)) return 0;
    const domain = registrableDomain(full);
    const older = await this.prisma.user.findMany({
      where: {
        email: null,
        id: { not: userId },
        OR: [
          { pendingEmail: { endsWith: `@${domain}`, mode: 'insensitive' } },
          { pendingEmail: { endsWith: `.${domain}`, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
      orderBy: { pendingEmailExpires: 'asc' },
      take: DISPLACE_BATCH,
    });
    const dropped = older.slice(0, Math.max(0, older.length - limit + 1)).map((u) => u.id);
    if (dropped.length === 0) return 0;
    const { count } = await this.prisma.user.updateMany({
      where: { id: { in: dropped }, email: null },
      data: { pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpires: null },
    });
    return count;
  }

  /**
   * The person at the mailbox said the sign-up was not theirs, or a newer
   * sign-up at the domain took its place (`displaced`): the account that
   * was waiting for this address goes, whatever its age. A verified
   * account is not touched, and neither is a disabled one. Returns whether
   * an account was removed.
   */
  async removePending(email: string, reason: 'not_me' | 'displaced' = 'not_me'): Promise<boolean> {
    const user = await findUserByEmail(this.prisma, email, {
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
      await this.ssf?.emit({ eventType: CAEP_EVENTS.accountPurged, subject: user.did, claims: { reason } });
    } catch (error: unknown) {
      this.logger.warn(`account-purged event not queued: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    await this.audit?.record({
      event: 'account.unverified.removed',
      sub: user.did,
      success: true,
      metadata: { userId: user.id, reason },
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
