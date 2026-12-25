import { Injectable, Logger } from '@nestjs/common';
import { ACCOUNT_STATE_SELECT, isAccountDisabled } from '../account/account-state';
import { AccountStateService } from '../account/account-state.service';
import { VOUCHED_IDENTITY } from '../auth/email-required';
import { RedisService } from '../common/redis.service';
import {
  ALERT_AUTO_SUSPEND_ENABLED,
  ALERT_AUTO_SUSPEND_MAX_ACCOUNT_AGE_DAYS,
  ALERT_AUTO_SUSPEND_MAX_PER_HOUR,
} from '../common/settings/security-alert-settings';
import { settingDef } from '../common/settings/settings.registry';
import { SettingsService } from '../common/settings/settings.service';
import { PrismaService } from '../prisma/prisma.service';
import type { SecurityEventDetails } from './catalogue';
import { SecurityEventsService } from './security-events.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;
const HOUR_SECONDS = 3600;
const CAP_KEY = 'security-alerts:suspended:hour';
/** An account suspended here is not suspended again for this long: an operator who gave it back is obeyed. */
const HANDLED_SECONDS = 86_400;
const handledKey = (userId: string): string => `security-alerts:suspended:account:${userId}`;
const CAP_ALERT_KEY = 'security-alerts:raised:auto_suspend_cap:all';
/** Who the audit row of the disable names: no operator did it. */
export const AUTO_SUSPEND_ACTOR = 'system:security-alerts';

/**
 * What became of the account an alert was about. `suspended` is the only
 * one that changed anything; every other is why the alert is all there is.
 */
export type SuspensionOutcome =
  | 'suspended'
  | 'switched_off'
  | 'no_account'
  | 'already_disabled'
  | 'recently_suspended'
  | 'proven_contact'
  | 'privileged'
  | 'too_old'
  | 'cap_reached'
  | 'failed';

export interface SuspensionCause {
  rule: string;
  userId: string;
  count: number;
  threshold: number;
  windowSeconds: number;
  details?: SecurityEventDetails;
  /** The rule suspends whether or not a contact was proven, and whatever the age (alert-rules.ts). */
  anyAccount?: boolean;
}

const ELIGIBILITY_SELECT = {
  ...ACCOUNT_STATE_SELECT,
  emailVerified: true,
  createdAt: true,
  metadata: true,
  _count: { select: { memberships: true } },
  oauthIdentities: { where: VOUCHED_IDENTITY, select: { id: true }, take: 1 },
} as const;

interface Candidate {
  disabledAt: Date | null;
  passwordHash: string | null;
  lockoutUntil: Date | null;
  failedLoginCount: number | null;
  emailVerified: boolean;
  createdAt: Date;
  metadata: unknown;
  _count: { memberships: number };
  oauthIdentities: Array<{ id: string }>;
}

/** An operator, a tenant admin or a demo persona: what the admin guards read in `users.metadata`. */
function isPrivileged(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object') return false;
  const blob = metadata as Record<string, unknown>;
  const roles = Array.isArray(blob.roles) ? blob.roles : [];
  return (
    blob.isAdmin === true ||
    blob.isSuperadmin === true ||
    blob.isDemo === true ||
    roles.includes('admin') ||
    roles.includes('superadmin')
  );
}

/**
 * Somebody stands behind the account: its e-mail address was verified (by a
 * mailed link or code, a passkey sign-up or a provider that vouches for it),
 * a Telegram user or an organisation's SAML connection signs it in
 * (email-required.ts), or an organisation has it as a member.
 */
function hasProvenContact(user: Candidate): boolean {
  return user.emailVerified || user.oauthIdentities.length > 0 || user._count.memberships > 0;
}

/**
 * The automatic answer to an alert about what an account did itself
 * (alert-rules.ts `suspends`): the account is disabled, by the same path an
 * operator's "disable" takes (AccountStateService.disable: sessions, refresh
 * tokens, agents and mailed links end with it), and only an operator gives
 * it back.
 *
 * Only an account nobody has proven a contact for is suspended, and only
 * while it is new; a rule about something no honest account does
 * (`anyAccount`: asking for the admin routes) suspends a verified one too. A verified account, an organisation's member, an operator
 * and a demo persona are never touched: a person who travels or changes
 * network must not lose their account to a count, and a suspension anybody
 * could provoke on somebody else's account would be a way to close it.
 *
 * At most ALERT_AUTO_SUSPEND_MAX_PER_HOUR accounts an hour, counted in Redis
 * for every replica, so a rule that is wrong cannot disable accounts faster
 * than an operator can notice. An account already disabled is left as it is,
 * and one an operator enabled again is not suspended a second time for a
 * day: by then the counts that suspended it have left every rule's window.
 */
@Injectable()
export class AccountAutoSuspension {
  private readonly logger = new Logger(AccountAutoSuspension.name);

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly redis: RedisService,
    private readonly accounts: AccountStateService,
    private readonly events: SecurityEventsService,
  ) {}

  private wholeNumber(key: string, range: { min: number; max: number }): number {
    const fallback = settingDef(key)?.default ?? '0';
    const raw = this.settings.value(key, fallback).trim();
    const n = Number.parseInt(/^\d{1,9}$/.test(raw) ? raw : fallback, 10);
    return n >= range.min && n <= range.max ? n : Number.parseInt(fallback, 10);
  }

  /** Why this account is not suspended, or null when it may be. */
  private refusalOf(
    user: Candidate | null,
    at: { now: Date; anyAccount?: boolean },
  ): SuspensionOutcome | null {
    const { now } = at;
    if (!user) return 'no_account';
    // Before anything else: for an admin a rule about admin routes raises no alert at all.
    if (isPrivileged(user.metadata)) return 'privileged';
    if (isAccountDisabled(user, now)) return 'already_disabled';
    if (at.anyAccount) return null;
    if (hasProvenContact(user)) return 'proven_contact';
    const maxAgeDays = this.wholeNumber(ALERT_AUTO_SUSPEND_MAX_ACCOUNT_AGE_DAYS, { min: 1, max: 365 });
    if (now.getTime() - user.createdAt.getTime() > maxAgeDays * DAY_MS) return 'too_old';
    return null;
  }

  /** One more suspension this hour, if the ceiling allows it. Says so once an hour when it does not. */
  private async underCap(): Promise<boolean> {
    const cap = this.wholeNumber(ALERT_AUTO_SUSPEND_MAX_PER_HOUR, { min: 0, max: 999_999_999 });
    if (cap > 0 && (await this.redis.incrWithTtl(CAP_KEY, HOUR_SECONDS)) <= cap) return true;
    if (await this.redis.setIfAbsent(CAP_ALERT_KEY, '1', HOUR_SECONDS)) {
      this.events.emit({
        event: 'security.alert',
        rule: 'auto_suspend_cap',
        actor: { kind: 'system' },
        details: { count: cap, threshold: cap, windowSeconds: HOUR_SECONDS },
      });
      this.logger.warn(`automatic suspension stopped for this hour: ceiling of ${cap} reached`);
    }
    return false;
  }

  /** Disable under the hourly ceiling. The mark is taken back when nothing was disabled. */
  private async disable(
    cause: SuspensionCause,
    mark: string,
  ): Promise<boolean> {
    try {
      if (!(await this.underCap())) {
        await this.redis.del(mark);
        return false;
      }
      await this.accounts.disable(cause.userId, {
        actor: AUTO_SUSPEND_ACTOR,
        reason: `auto:${cause.rule}`,
        cause: 'auto_suspend',
        // Written with the disable (must-write.ts): no suspension without its record.
        also: [
          {
            event: 'account.suspended',
            rule: cause.rule,
            subjectUserId: cause.userId,
            actor: { kind: 'system' },
            reason: 'account_disabled',
            details: {
              ...cause.details,
              count: cause.count,
              threshold: cause.threshold,
              windowSeconds: cause.windowSeconds,
            },
          },
        ],
      });
      return true;
    } catch (error: unknown) {
      await this.redis.del(mark).catch(() => undefined);
      throw error;
    }
  }

  /** Suspend the account the alert is about, when every condition holds. Never throws. */
  async consider(cause: SuspensionCause, now: Date = new Date()): Promise<SuspensionOutcome> {
    try {
      if (!UUID.test(cause.userId)) return 'no_account';
      const user: Candidate | null = await this.prisma.user.findUnique({
        where: { id: cause.userId },
        select: ELIGIBILITY_SELECT,
      });
      const refused = this.refusalOf(user, { now, anyAccount: cause.anyAccount });
      if (refused) return refused;
      if (!this.settings.flag(ALERT_AUTO_SUSPEND_ENABLED)) return 'switched_off';
      const mark = handledKey(cause.userId);
      if (!(await this.redis.setIfAbsent(mark, cause.rule, HANDLED_SECONDS))) return 'recently_suspended';
      if (!(await this.disable(cause, mark))) return 'cap_reached';
      this.logger.warn(
        `account suspended: rule=${cause.rule} subject=${cause.userId} count=${cause.count} ` +
          `threshold=${cause.threshold}`,
      );
      return 'suspended';
    } catch (error: unknown) {
      const message = error instanceof Error ? (error.message.split('\n')[0] ?? 'unknown') : 'unknown';
      this.logger.warn(`account not suspended: rule=${cause.rule} subject=${cause.userId}: ${message}`);
      return 'failed';
    }
  }
}
