import {
  ALERT_ACCOUNT_RATE_LIMIT_REFUSALS,
  ALERT_ACCOUNT_RATE_LIMIT_WINDOW_MINUTES,
  ALERT_EXISTING_ACCOUNT_REFUSALS,
  ALERT_NEW_ACCOUNT_MANY_ADDRESSES,
  ALERT_SAME_MAILBOX_ADDRESSES,
  ALERT_SIGNUP_BURST_ADDRESSES,
} from '../common/settings/security-alert-settings';

export type AlertRuleName =
  | 'signup_burst'
  | 'same_mailbox_many_addresses'
  | 'new_account_many_addresses'
  | 'existing_account_refusals'
  | 'account_rate_limit_refusals';

export interface AlertRule {
  rule: AlertRuleName;
  /** The runtime setting that holds its threshold (Admin → Settings → Security alerts). 0 = off. */
  setting: string;
  /** What is counted, in seconds back from now. */
  windowSeconds: number;
  /** A runtime setting that holds the window in minutes, when an operator may change it. */
  windowMinutesSetting?: string;
  /**
   * After an alert, the same subject (the platform, a mailbox, an account)
   * is not alerted on again for this long: a wave that goes on is one alert
   * per period, not one per pass. Never shorter than the window, or the rows
   * that raised an alert would raise it again.
   */
  quietSeconds: number;
  /**
   * The count is made only of what the account did itself, signed in: the
   * account may be suspended for it (account-auto-suspension.ts). A rule that
   * counts what anybody can do to an account (try its mailbox, be refused at
   * its door) never suspends: it would let a stranger close somebody's account.
   */
  suspends?: boolean;
}

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;

/** How old an account may be to count as new. */
export const NEW_ACCOUNT_SECONDS = 7 * DAY;

/** At most this many subjects of one rule are alerted on in one pass. */
export const ALERTS_PER_PASS = 20;

export const ALERT_RULES: readonly AlertRule[] = [
  {
    rule: 'signup_burst',
    setting: ALERT_SIGNUP_BURST_ADDRESSES,
    windowSeconds: 10 * MINUTE,
    quietSeconds: HOUR,
  },
  {
    rule: 'same_mailbox_many_addresses',
    setting: ALERT_SAME_MAILBOX_ADDRESSES,
    windowSeconds: HOUR,
    quietSeconds: HOUR,
  },
  {
    rule: 'new_account_many_addresses',
    setting: ALERT_NEW_ACCOUNT_MANY_ADDRESSES,
    windowSeconds: DAY,
    quietSeconds: DAY,
    suspends: true,
  },
  {
    rule: 'existing_account_refusals',
    setting: ALERT_EXISTING_ACCOUNT_REFUSALS,
    windowSeconds: HOUR,
    quietSeconds: HOUR,
  },
  {
    rule: 'account_rate_limit_refusals',
    setting: ALERT_ACCOUNT_RATE_LIMIT_REFUSALS,
    windowSeconds: HOUR,
    windowMinutesSetting: ALERT_ACCOUNT_RATE_LIMIT_WINDOW_MINUTES,
    quietSeconds: HOUR,
    suspends: true,
  },
];

/**
 * The limits whose refusals `account_rate_limit_refusals` counts, by
 * `details.bucket` of `rate_limit.hit`: the daily count of e-mail changes an
 * account asked for (email-code-limits.service.ts), and the per-address
 * limit of the two routes a signed-in account changes its address or asks
 * for its verification mail through (http-refusal.ts).
 */
export const ACCOUNT_SENSITIVE_BUCKETS: readonly string[] = [
  'email-change:daily',
  'POST /v1/auth/identity/email/change',
  'POST /v1/auth/identity/email/resend-verification',
];
