import type { SettingDef } from './settings.registry';

export const ALERT_SIGNUP_BURST_ADDRESSES = 'ALERT_SIGNUP_BURST_ADDRESSES';
export const ALERT_SAME_MAILBOX_ADDRESSES = 'ALERT_SAME_MAILBOX_ADDRESSES';
export const ALERT_NEW_ACCOUNT_MANY_ADDRESSES = 'ALERT_NEW_ACCOUNT_MANY_ADDRESSES';
export const ALERT_EXISTING_ACCOUNT_REFUSALS = 'ALERT_EXISTING_ACCOUNT_REFUSALS';

const GROUP = 'Security alerts';
const COMMON =
  ' An alert is a `security.alert` event and one warning in the log, once per wave. ' +
  'A whole number; 0 turns this alert off. A value that is not a whole number is not obeyed: the default applies.';

/**
 * The thresholds of the alert evaluator (src/security-events/security-alerts.evaluator.ts).
 * What each one counts, and over which window, is in src/security-events/alert-rules.ts.
 */
export const SECURITY_ALERT_SETTINGS: readonly SettingDef[] = [
  {
    key: ALERT_SIGNUP_BURST_ADDRESSES,
    type: 'text',
    group: GROUP,
    label: 'Sign-ups: distinct addresses in 10 minutes',
    description:
      'Alert when sign-ups (accounts created and sign-ups refused, every method together) came from at ' +
      'least this many distinct addresses (IPv6: /64 networks) in the last 10 minutes.' +
      COMMON,
    default: '30',
  },
  {
    key: ALERT_SAME_MAILBOX_ADDRESSES,
    type: 'text',
    group: GROUP,
    label: 'One mailbox: distinct addresses in an hour',
    description:
      'Alert when one mailbox (or wallet) was tried from at least this many distinct addresses in the ' +
      'last hour: sign-ins, sign-ups, codes, links and password resets asked for it, let through or not. ' +
      'The alert names the mailbox by its keyed hash and its domain, never by its address.' +
      COMMON,
    default: '5',
  },
  {
    key: ALERT_NEW_ACCOUNT_MANY_ADDRESSES,
    type: 'text',
    group: GROUP,
    label: 'A new account: sign-in addresses in a day',
    description:
      'Alert when an account created in the last 7 days signed in from at least this many distinct ' +
      'addresses in the last 24 hours.' +
      COMMON,
    default: '5',
  },
  {
    key: ALERT_EXISTING_ACCOUNT_REFUSALS,
    type: 'text',
    group: GROUP,
    label: 'One account: refused attempts in an hour',
    description:
      'Alert when attempts on one existing account (sign-ins, codes, links, password resets, credential ' +
      'changes, step-ups) were refused at least this many times in the last hour.' +
      COMMON,
    default: '20',
  },
];
