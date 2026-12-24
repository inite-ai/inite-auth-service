import type { SettingDef } from './settings.registry';

/**
 * Runtime settings of docs/TOKEN-ACCEPTANCE.md: the daily limits of open registration and
 * the longest a sign-in may be kept alive by refresh.
 */
export const TOKEN_ACCEPTANCE_SETTINGS: readonly SettingDef[] = [
  {
    key: 'DCR_DAILY_CAP_PER_ADDRESS',
    type: 'text',
    group: 'Security features',
    label: 'Self-registered clients per address per day',
    description:
      'RFC 7591 open registration: how many clients one address may register in 24 hours. A whole number; 20 when not set.',
  },
  {
    key: 'DCR_DAILY_CAP',
    type: 'text',
    group: 'Security features',
    label: 'Self-registered clients per day, overall',
    description:
      'How many clients may be registered through open registration in 24 hours, by everyone together. A whole number; 500 when not set.',
  },
  {
    key: 'REFRESH_ABSOLUTE_LIFETIME',
    type: 'duration',
    group: 'Tokens',
    label: 'Longest sign-in kept alive by refresh (own applications)',
    description:
      'How long after a sign-in a first-party application may keep refreshing it. Each rotation ' +
      'gives a refresh token another 7 days; past this age the family ends and the person signs in again.',
    default: '90d',
    maxSeconds: 365 * 86400,
  },
  {
    key: 'REFRESH_ABSOLUTE_LIFETIME_THIRD_PARTY',
    type: 'duration',
    group: 'Tokens',
    label: 'Longest sign-in kept alive by refresh (other applications)',
    description:
      'The same ceiling for third-party and self-registered applications (assistants, CLIs, MCP clients).',
    default: '30d',
    maxSeconds: 365 * 86400,
  },
];
