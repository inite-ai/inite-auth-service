import type { SettingDef } from './settings.registry';

const GROUP = 'Sign-up protection';
const UNPROVEN =
  'An address is unproven until somebody who reads its mailbox has completed a link or a code ' +
  'for an account with that address. ';

/**
 * Limits on mail this server sends to addresses nobody has proven
 * (src/common/mail-budget). Part of the Sign-up protection group.
 */
export const MAIL_SETTINGS: readonly SettingDef[] = [
  {
    key: 'MAIL_UNPROVEN_HOURLY_LIMIT',
    type: 'text',
    group: GROUP,
    label: 'Mail to unproven addresses per hour',
    description:
      UNPROVEN +
      'This is how many such mails may go out in one hour through every door together ' +
      '(password sign-up, resend, sign-in link, e-mail code, e-mail change, password reset). ' +
      'Past it the request is answered as usual and nothing is sent. A whole number; 0 turns the limit off.',
    default: '30',
  },
  {
    key: 'MAIL_UNPROVEN_DAILY_LIMIT',
    type: 'text',
    group: GROUP,
    label: 'Mail to unproven addresses per day',
    description:
      'The same count as MAIL_UNPROVEN_HOURLY_LIMIT over 24 hours. A whole number; 0 turns the limit off.',
    default: '200',
  },
  {
    key: 'MAIL_UNPROVEN_PER_DOMAIN_HOURLY_LIMIT',
    type: 'text',
    group: GROUP,
    label: 'Mail to unproven addresses per recipient domain per hour',
    description:
      'How many mails to unproven addresses may go to one recipient domain in one hour, so that ' +
      'one mailbox provider is not the whole budget. A large provider counts as one domain like any ' +
      'other. A whole number; 0 turns the limit off.',
    default: '10',
  },
  {
    key: 'MAIL_PER_RECIPIENT_COOLDOWN_SECONDS',
    type: 'text',
    group: GROUP,
    label: 'Seconds between mails to one unproven address',
    description:
      'After a mail to an unproven address, how long until the next one to the same mailbox, ' +
      'whichever door asks. Spellings of one mailbox (case, +tag, dots at Gmail) count as one. ' +
      'A whole number of seconds; 0 turns the wait off.',
    default: '60',
  },
  {
    key: 'MAIL_PER_RECIPIENT_DAILY_LIMIT',
    type: 'text',
    group: GROUP,
    label: 'Mails to one unproven address per day',
    description:
      'How many mails one unproven mailbox may get in 24 hours through every door together. ' +
      'A whole number; 0 turns the limit off.',
    default: '5',
  },
  {
    key: 'UNVERIFIED_ACCOUNT_TTL_HOURS',
    type: 'text',
    group: GROUP,
    label: 'Hours an unverified account is kept',
    description:
      'An account whose e-mail address was never verified, and that has nothing else on it (no ' +
      'membership, token, passkey, wallet or linked sign-in), is removed this many hours after it ' +
      'was created, so an address somebody else typed is free again for its owner. Accounts an ' +
      'operator disabled are never removed. Takes effect only with UNVERIFIED_ACCOUNT_PRUNE_ENABLED. ' +
      'A whole number of hours, at least 1.',
    default: '72',
  },
  {
    key: 'UNVERIFIED_ACCOUNT_PRUNE_ENABLED',
    type: 'flag',
    group: GROUP,
    label: 'Remove stale unverified accounts',
    description:
      'Off: once an hour the server only logs how many accounts it would remove ' +
      '(`account.unverified.prune` with dryRun true). On: it removes them. Read the logged count ' +
      'before turning this on.',
  },
];
