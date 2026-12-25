import type { SettingDef } from './settings.registry';

export const ALERT_SIGNUP_BURST_ADDRESSES = 'ALERT_SIGNUP_BURST_ADDRESSES';
export const ALERT_SAME_MAILBOX_ADDRESSES = 'ALERT_SAME_MAILBOX_ADDRESSES';
export const ALERT_NEW_ACCOUNT_MANY_ADDRESSES = 'ALERT_NEW_ACCOUNT_MANY_ADDRESSES';
export const ALERT_EXISTING_ACCOUNT_REFUSALS = 'ALERT_EXISTING_ACCOUNT_REFUSALS';
export const ALERT_ACCOUNT_RATE_LIMIT_REFUSALS = 'ALERT_ACCOUNT_RATE_LIMIT_REFUSALS';
export const ALERT_ACCOUNT_RATE_LIMIT_WINDOW_MINUTES = 'ALERT_ACCOUNT_RATE_LIMIT_WINDOW_MINUTES';
export const ALERT_ACCOUNT_ADMIN_REFUSALS = 'ALERT_ACCOUNT_ADMIN_REFUSALS';
export const ALERT_ACCOUNT_ADMIN_REFUSALS_WINDOW_MINUTES = 'ALERT_ACCOUNT_ADMIN_REFUSALS_WINDOW_MINUTES';
export const ALERT_AUTO_SUSPEND_ENABLED = 'ALERT_AUTO_SUSPEND_ENABLED';
export const ALERT_AUTO_SUSPEND_MAX_ACCOUNT_AGE_DAYS = 'ALERT_AUTO_SUSPEND_MAX_ACCOUNT_AGE_DAYS';
export const ALERT_AUTO_SUSPEND_MAX_PER_HOUR = 'ALERT_AUTO_SUSPEND_MAX_PER_HOUR';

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
  {
    key: ALERT_ACCOUNT_RATE_LIMIT_REFUSALS,
    type: 'text',
    group: GROUP,
    label: 'One account: limits hit on its e-mail address',
    description:
      'Alert when one signed-in account was refused by a limit at least this many times in the window ' +
      'below, on changing its e-mail address or asking for its verification mail again. Only refusals ' +
      'of requests the account made itself are counted.' +
      COMMON,
    default: '10',
  },
  {
    key: ALERT_ACCOUNT_RATE_LIMIT_WINDOW_MINUTES,
    type: 'text',
    group: GROUP,
    label: 'One account: limits hit, window in minutes',
    description:
      'Over how many minutes the refusals above are counted: a whole number from 1 to 1440. Any other ' +
      'value is not obeyed: the default applies.',
    default: '60',
  },
  {
    key: ALERT_ACCOUNT_ADMIN_REFUSALS,
    type: 'text',
    group: GROUP,
    label: 'One account: refused on admin routes',
    description:
      'Alert when a signed-in account that is no operator and no admin of any tenant was refused on ' +
      'the admin routes (/v1/admin/) at least this many times in the window below, or was refused ' +
      'even once on an admin route that changes a privilege (roles, a user, a setting, a client or ' +
      'its secret, an API key). The one request the admin page makes to see whether it may open is ' +
      'not counted. With automatic suspension on, the account is suspended whether or not its ' +
      'e-mail address is verified and whatever its age.' +
      COMMON,
    default: '5',
  },
  {
    key: ALERT_ACCOUNT_ADMIN_REFUSALS_WINDOW_MINUTES,
    type: 'text',
    group: GROUP,
    label: 'One account: refused on admin routes, window in minutes',
    description:
      'Over how many minutes the refusals above are counted: a whole number from 1 to 1440. Any other ' +
      'value is not obeyed: the default applies.',
    default: '15',
  },
  {
    key: ALERT_AUTO_SUSPEND_ENABLED,
    type: 'flag',
    group: GROUP,
    label: 'Suspend an unproven new account an alert is about',
    description:
      'When an alert about what an account did itself is raised (a new account signing in from many ' +
      'addresses; an account hitting the limits on its e-mail address), the account is disabled and ' +
      'its sessions, refresh tokens and agents are ended, if nobody has proven a contact for it: its ' +
      'e-mail address is not verified, it has no Telegram or SAML sign-in and no organisation ' +
      'membership. An account with a verified address, an operator or tenant admin, a demo persona ' +
      'and an account older than the age below are never suspended: for those the alert is all there ' +
      'is. Refusals on the admin routes are the exception: they suspend a verified account too. The suspension is an `account.suspended` event; Admin → Users → Enable gives the account back.',
    default: 'true',
  },
  {
    key: ALERT_AUTO_SUSPEND_MAX_ACCOUNT_AGE_DAYS,
    type: 'text',
    group: GROUP,
    label: 'Automatic suspension: oldest account, in days',
    description:
      'An account created more than this many days ago is never suspended automatically. A whole ' +
      'number from 1 to 365; any other value is not obeyed: the default applies.',
    default: '7',
  },
  {
    key: ALERT_AUTO_SUSPEND_MAX_PER_HOUR,
    type: 'text',
    group: GROUP,
    label: 'Automatic suspension: most accounts in an hour',
    description:
      'At most this many accounts are suspended automatically in one hour, all rules together. Past ' +
      'it the alerts are still raised, one more alert (`auto_suspend_cap`) says the ceiling was ' +
      'reached, and nothing is suspended until the hour is over. A whole number; 0 suspends nobody.',
    default: '20',
  },
];
