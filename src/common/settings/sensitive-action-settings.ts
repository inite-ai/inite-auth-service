import type { SettingDef } from './settings.registry';

/** How recent a sign-in a change to the account's credentials needs (auth/recent-auth.guard.ts). */
export const SENSITIVE_ACTION_MAX_AUTH_AGE_SECONDS = 'SENSITIVE_ACTION_MAX_AUTH_AGE_SECONDS';
export const SENSITIVE_ACTION_MAX_AUTH_AGE_DEFAULT = 900;

export const SENSITIVE_ACTION_SETTINGS: readonly SettingDef[] = [
  {
    key: SENSITIVE_ACTION_MAX_AUTH_AGE_SECONDS,
    type: 'duration',
    group: 'Security features',
    label: 'Sign-in age for changes to credentials',
    description:
      'How long after a sign-in (or a confirmation with a passkey or an e-mailed code) a person may change ' +
      'their password, e-mail address, passkeys, two-factor setup or linked wallets, sign out everywhere, or ' +
      'delete the account, before being asked to confirm again. In seconds (900) or as 15m. 0 turns the check off.',
    default: String(SENSITIVE_ACTION_MAX_AUTH_AGE_DEFAULT),
    maxSeconds: 24 * 3600,
  },
];
