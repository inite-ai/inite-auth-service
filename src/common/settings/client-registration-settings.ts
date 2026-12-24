import type { SettingDef } from './settings.registry';

/** Runtime settings of Client ID Metadata Documents (client-metadata-document.ts). See SECURITY.md. */
export const CLIENT_REGISTRATION_SETTINGS: readonly SettingDef[] = [
  {
    key: 'CLIENT_ID_METADATA_DOCUMENTS_ENABLED',
    type: 'flag',
    group: 'Security features',
    label: 'Client ID Metadata Documents',
    description:
      'An https URL as client_id names the client’s own metadata document (the registration MCP ' +
      'prefers over RFC 7591). Such a client is public, never first-party and always asks for consent. ' +
      'Off = a URL client_id is refused, tokens of such clients can no longer be refreshed, and ' +
      'discovery stops advertising `client_id_metadata_document_supported`.',
    default: 'true',
  },
  {
    key: 'CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS',
    type: 'csv',
    group: 'Security features',
    label: 'Hosts refused as metadata-document clients',
    description:
      'Comma-separated host names. A client_id URL on a listed host, or on any subdomain of it, is ' +
      'refused at once: its document is not fetched and tokens it already holds are not refreshed.',
  },
];
