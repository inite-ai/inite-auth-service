import type { SettingDef } from './settings.registry';

/** Platform operators (issue #363, auth/operator-assurance.ts). */
export const OPERATOR_SETTINGS: readonly SettingDef[] = [
  {
    key: 'OPERATOR_REQUIRES_PASSKEY',
    type: 'flag',
    group: 'Platform operators',
    label: 'Operator power needs a recent passkey',
    description:
      'A superadmin account is a platform operator (the `platform_role` claim, this admin panel) only after a ' +
      'passkey sign-in or passkey step-up no older than the age below; otherwise it is an ordinary user. ' +
      'Can be turned on only from a fresh passkey session, and only when a superadmin has a passkey. ' +
      'Set it here, not in the environment (docs/OPERATOR-PASSKEY.md).',
  },
  {
    key: 'OPERATOR_PASSKEY_MAX_AGE',
    type: 'duration',
    group: 'Platform operators',
    label: 'Passkey sign-in age for operator power',
    description:
      'How old the last passkey ceremony may be for a token to say "operator" (e.g. 12h). A refresh past it drops the claim.',
    default: '12h',
    maxSeconds: 7 * 24 * 3600,
  },
  {
    key: 'OPERATOR_TOKEN_TTL',
    type: 'duration',
    group: 'Platform operators',
    label: 'Operator access-token TTL',
    description:
      'Longest lifetime of a token that says "operator" while the passkey rule is on (e.g. 10m). The shorter of this and the usual TTL applies.',
    default: '10m',
    maxSeconds: 3600,
  },
];
