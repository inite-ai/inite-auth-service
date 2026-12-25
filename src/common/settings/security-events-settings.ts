import type { SettingDef } from './settings.registry';

/** How long security events are kept (src/security-events/security-events.retention.ts). */
export const SECURITY_EVENTS_SETTINGS: readonly SettingDef[] = [
  {
    key: 'SECURITY_EVENTS_RETENTION',
    type: 'duration',
    group: 'Security events',
    label: 'Retention of change events',
    description:
      'How long events about accounts, clients, consents and operator actions stay in the ' +
      'security event table (e.g. 400d). Older rows are removed hourly. A value under one day ' +
      'is not obeyed: the default applies.',
    default: '400d',
    maxSeconds: 3650 * 86400,
  },
  {
    key: 'SECURITY_EVENTS_VOLUME_RETENTION',
    type: 'duration',
    group: 'Security events',
    label: 'Retention of sign-in, token and refusal events',
    description:
      'How long the high-volume events (sign-ins and every other attempt on a credential: codes ' +
      'and links asked for, password resets, refused changes; tokens issued, refreshed and ' +
      'refused; rate-limit hits, policy refusals) stay in the security event table (e.g. 90d). A value ' +
      'under one day is not obeyed: the default applies.',
    default: '90d',
    maxSeconds: 3650 * 86400,
  },
];
