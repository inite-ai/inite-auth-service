import type { SettingDef } from './settings.registry';

/** Rich Authorization Requests (RFC 9396): the accepted types. The switch is RAR_ENABLED. */
export const RAR_SETTINGS: readonly SettingDef[] = [
  {
    key: 'AUTHORIZATION_DETAILS_TYPES',
    type: 'csv',
    group: 'Rich Authorization Requests',
    label: 'Accepted authorization_details types',
    description: 'Comma-separated allow-list advertised in discovery + enforced.',
    default: 'inite_mcp_resource,payment_initiation,inite_wallet',
  },
];
