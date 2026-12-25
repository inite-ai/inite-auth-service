import {
  ALERT_EXISTING_ACCOUNT_REFUSALS,
  ALERT_NEW_ACCOUNT_MANY_ADDRESSES,
  ALERT_SAME_MAILBOX_ADDRESSES,
  ALERT_SIGNUP_BURST_ADDRESSES,
} from '../common/settings/security-alert-settings';

export type AlertRuleName =
  | 'signup_burst'
  | 'same_mailbox_many_addresses'
  | 'new_account_many_addresses'
  | 'existing_account_refusals';

export interface AlertRule {
  rule: AlertRuleName;
  /** The runtime setting that holds its threshold (Admin → Settings → Security alerts). 0 = off. */
  setting: string;
  /** What is counted, in seconds back from now. */
  windowSeconds: number;
  /**
   * After an alert, the same subject (the platform, a mailbox, an account)
   * is not alerted on again for this long: a wave that goes on is one alert
   * per period, not one per pass. Never shorter than the window, or the rows
   * that raised an alert would raise it again.
   */
  quietSeconds: number;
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
  },
  {
    rule: 'existing_account_refusals',
    setting: ALERT_EXISTING_ACCOUNT_REFUSALS,
    windowSeconds: HOUR,
    quietSeconds: HOUR,
  },
];
