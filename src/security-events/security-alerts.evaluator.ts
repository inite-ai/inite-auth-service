import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { MetricsService } from '../common/metrics.service';
import { RedisService } from '../common/redis.service';
import { settingDef } from '../common/settings/settings.registry';
import { SettingsService } from '../common/settings/settings.service';
import { AccountAutoSuspension, type SuspensionOutcome } from './account-auto-suspension';
import {
  ACCOUNT_SENSITIVE_BUCKETS,
  ADMIN_PRIVILEGED_WRITES,
  ADMIN_PROBE_ROUTES,
  ADMIN_ROUTE_LIKE,
  ALERT_RULES,
  ALERTS_PER_PASS,
  NEW_ACCOUNT_SECONDS,
  type AlertRule,
  type AlertRuleName,
} from './alert-rules';
import type { SecurityEventDetails } from './catalogue';
import { SecurityBurstsStore } from './security-bursts.store';
import { SecurityEventsService } from './security-events.service';

const PASS_EVERY_MS = 60_000;
/** A little under one pass: the next pass, on whichever replica, finds the lock gone. */
const LOCK_SECONDS = 50;
const LOCK_KEY = 'security-alerts:pass';
const quietKey = (rule: string, subject: string): string => `security-alerts:raised:${rule}:${subject}`;

/** What a rule found over its threshold. */
interface Finding {
  /** What the alert is about, for the quiet period: `all`, a mailbox hash, an account id. */
  subject: string;
  count: number;
  subjectUserId?: string | null;
  details?: SecurityEventDetails;
}

export interface RaisedAlert extends Finding {
  rule: AlertRuleName;
  threshold: number;
  /** What became of the account, for a rule that may suspend it. */
  suspension?: SuspensionOutcome;
}

const MAX_WINDOW_MINUTES = 1440;
/** An alert names at most this many of the routes an account was refused on. */
const ROUTES_IN_DETAILS = 20;

const messageOf = (error: unknown): string =>
  error instanceof Error ? (error.message.split('\n')[0] ?? 'unknown') : 'unknown';

/**
 * The alert evaluator: once a minute, one replica (a lock in Redis) asks the
 * burst questions of `security_events` (security-bursts.store.ts) with the
 * thresholds an operator set (Admin → Settings → Security alerts), and for
 * each answer over its threshold writes one `security.alert` event and one
 * warning in the log.
 *
 * One alert per wave: after an alert its subject is quiet for the rule's
 * period (alert-rules.ts), kept in Redis, so every replica knows. A threshold
 * of 0 turns its rule off. Without Redis nothing is evaluated: an alert that
 * cannot be remembered would be written again by every pass.
 *
 * Nothing leaves the server from here: the event is in the table and on the
 * log stream, the warning is in the log, and `security_alerts_total{rule}`
 * is on /metrics for whatever watches those.
 */
@Injectable()
export class SecurityAlertsEvaluator implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SecurityAlertsEvaluator.name);
  private timer?: NodeJS.Timeout;

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly bursts: SecurityBurstsStore,
    private readonly settings: SettingsService,
    private readonly redis: RedisService,
    private readonly events: SecurityEventsService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly suspension?: AccountAutoSuspension,
  ) {}

  onModuleInit(): void {
    // unref: the job never keeps the process alive on its own.
    this.timer = setInterval(() => void this.tick(), PASS_EVERY_MS).unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The threshold of a rule: the setting when it is a whole number, else its default. 0 = off. */
  threshold(rule: AlertRule): number {
    const fallback = settingDef(rule.setting)?.default ?? '0';
    const raw = this.settings.value(rule.setting, fallback).trim();
    return Number.parseInt(/^\d{1,9}$/.test(raw) ? raw : fallback, 10);
  }

  /** The window of a rule: its setting in minutes when it has one and it is in range, else its own. */
  windowSeconds(rule: AlertRule): number {
    if (!rule.windowMinutesSetting) return rule.windowSeconds;
    const raw = this.settings.value(rule.windowMinutesSetting, '').trim();
    const minutes = /^\d{1,4}$/.test(raw) ? Number.parseInt(raw, 10) : 0;
    return minutes >= 1 && minutes <= MAX_WINDOW_MINUTES ? minutes * 60 : rule.windowSeconds;
  }

  /** One pass, if this replica gets the lock. Never throws: it runs on a timer. */
  async tick(now: Date = new Date()): Promise<RaisedAlert[]> {
    try {
      if (!(await this.redis.setIfAbsent(LOCK_KEY, '1', LOCK_SECONDS))) return [];
    } catch (error: unknown) {
      this.logger.debug(`security alerts not evaluated, no lock: ${messageOf(error)}`);
      return [];
    }
    return this.evaluate(now);
  }

  /** Every rule that is on, each by itself: one that fails does not stop the others. */
  async evaluate(now: Date = new Date()): Promise<RaisedAlert[]> {
    const raised: RaisedAlert[] = [];
    for (const rule of ALERT_RULES) {
      const threshold = this.threshold(rule);
      if (threshold <= 0) continue;
      try {
        const windowSeconds = this.windowSeconds(rule);
        const since = new Date(now.getTime() - windowSeconds * 1000);
        for (const finding of await this.findings(rule.rule, { since, min: threshold, now })) {
          const at = { threshold, windowSeconds };
          const suspension = await this.suspend(rule, finding, { ...at, now });
          // An admin's console asks for lists it may not read: no alert about that.
          if (rule.anyAccount && suspension === 'privileged') continue;
          if (await this.raise(rule, finding, { ...at, suspension })) {
            raised.push({ ...finding, rule: rule.rule, threshold, ...(suspension ? { suspension } : {}) });
          }
        }
      } catch (error: unknown) {
        this.logger.warn(`security alert rule ${rule.rule} not evaluated: ${messageOf(error)}`);
      }
    }
    return raised;
  }

  private async findings(
    rule: AlertRuleName,
    at: { since: Date; min: number; now: Date },
  ): Promise<Finding[]> {
    const { since, min, now } = at;
    const scope = { since, min, limit: ALERTS_PER_PASS };
    switch (rule) {
      case 'signup_burst': {
        const all = await this.bursts.signups(since);
        if (all.addresses < min) return [];
        const { addresses, ...rest } = all;
        return [{ subject: 'all', count: addresses, details: rest }];
      }
      case 'same_mailbox_many_addresses':
        return (await this.bursts.mailboxes(scope)).map((row) => ({
          subject: row.identifierHash,
          count: row.addresses,
          subjectUserId: row.subjectUserId,
          details: {
            identifierHash: row.identifierHash,
            identifierKind: row.identifierKind,
            emailDomain: row.emailDomain,
            attempts: row.attempts,
            refused: row.refused,
          },
        }));
      case 'new_account_many_addresses': {
        const createdSince = new Date(now.getTime() - NEW_ACCOUNT_SECONDS * 1000);
        return (await this.bursts.newAccounts({ ...scope, createdSince })).map((row) => ({
          subject: row.subjectUserId,
          count: row.addresses,
          subjectUserId: row.subjectUserId,
          details: { signIns: row.signIns, networks: row.networks },
        }));
      }
      case 'account_rate_limit_refusals':
        return (await this.bursts.limitHits({ ...scope, buckets: ACCOUNT_SENSITIVE_BUCKETS })).map(
          (row) => ({
            subject: row.subjectUserId,
            count: row.refused,
            subjectUserId: row.subjectUserId,
            details: { addresses: row.addresses, buckets: row.buckets },
          }),
        );
      case 'account_admin_route_refusals':
        return (
          await this.bursts.adminRefusals({
            ...scope,
            like: ADMIN_ROUTE_LIKE,
            probes: ADMIN_PROBE_ROUTES,
            writes: ADMIN_PRIVILEGED_WRITES,
          })
        ).map((row) => ({
          subject: row.subjectUserId,
          count: row.refused,
          subjectUserId: row.subjectUserId,
          details: {
            privilegedWrites: row.privilegedWrites,
            addresses: row.addresses,
            routes: row.routes.slice(0, ROUTES_IN_DETAILS),
          },
        }));
      case 'existing_account_refusals':
        return (await this.bursts.accounts(scope)).map((row) => ({
          subject: row.subjectUserId,
          count: row.refused,
          subjectUserId: row.subjectUserId,
          details: { addresses: row.addresses, doors: row.doors, reasons: row.reasons },
        }));
    }
  }

  /** The account of a rule that may suspend, handed to AccountAutoSuspension. */
  private async suspend(
    rule: AlertRule,
    finding: Finding,
    at: { threshold: number; windowSeconds: number; now: Date },
  ): Promise<SuspensionOutcome | undefined> {
    if (!rule.suspends || !this.suspension || !finding.subjectUserId) return undefined;
    return this.suspension.consider(
      {
        rule: rule.rule,
        userId: finding.subjectUserId,
        count: finding.count,
        threshold: at.threshold,
        windowSeconds: at.windowSeconds,
        details: finding.details,
        anyAccount: rule.anyAccount,
      },
      at.now,
    );
  }

  /** Write the alert unless its subject is inside the quiet period of this rule. */
  private async raise(
    rule: AlertRule,
    finding: Finding,
    at: { threshold: number; windowSeconds: number; suspension?: SuspensionOutcome },
  ): Promise<boolean> {
    const { threshold, windowSeconds } = at;
    const first = await this.redis.setIfAbsent(
      quietKey(rule.rule, finding.subject),
      '1',
      Math.max(rule.quietSeconds, windowSeconds),
    );
    if (!first) return false;
    this.events.emit({
      event: 'security.alert',
      rule: rule.rule,
      actor: { kind: 'system' },
      subjectUserId: finding.subjectUserId ?? null,
      details: {
        ...finding.details,
        count: finding.count,
        threshold,
        windowSeconds,
        ...(at.suspension ? { suspension: at.suspension } : {}),
      },
    });
    this.metrics?.securityAlerts.inc({ rule: rule.rule });
    const about = finding.subject === 'all' ? '' : ` subject=${finding.subject}`;
    this.logger.warn(
      `security alert: rule=${rule.rule} count=${finding.count} threshold=${threshold} ` +
        `window=${windowSeconds}s${about}`,
    );
    return true;
  }
}
