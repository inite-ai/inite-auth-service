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
      'prefers over RFC 7591). Such a client is public or authenticates with its own key ' +
      '(private_key_jwt), is never first-party and always asks for consent. ' +
      'Off = a URL client_id is refused, tokens of such clients can no longer be refreshed, and ' +
      'discovery stops advertising `client_id_metadata_document_supported`. On = the mode below decides ' +
      'which hosts are read.',
    default: 'true',
  },
  {
    key: 'CLIENT_ID_METADATA_DOCUMENT_MODE',
    type: 'text',
    group: 'Security features',
    label: 'Which hosts may name a metadata-document client',
    description:
      '`allowlist` (default): only a client_id URL on a host listed below is fetched; any other host is ' +
      'refused before a request leaves this server, and a `client.metadata.refused` security event names ' +
      'the host. A client on an unlisted host that people already approved keeps working from its stored ' +
      'row and is not read again. `open`: any public https host is fetched. `off`: the same as turning ' +
      'the switch above off.',
    default: 'allowlist',
    options: ['allowlist', 'open', 'off'],
  },
  {
    key: 'CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS',
    type: 'csv',
    group: 'Security features',
    label: 'Hosts accepted as metadata-document clients',
    description:
      'Comma-separated, for the `allowlist` mode. An entry is one exact host name (`claude.ai`) or ' +
      '`*.example.com` for every subdomain of example.com (not example.com itself). Emptying the list ' +
      'restores the default; the deny-list below wins over it.',
    default: 'claude.ai,chatgpt.com,vscode.dev',
  },
  {
    key: 'CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS',
    type: 'csv',
    group: 'Security features',
    label: 'Hosts refused as metadata-document clients',
    description:
      'Comma-separated host names. A client_id URL on a listed host, or on any subdomain of it, is ' +
      'refused at once in every mode: its document is not fetched and tokens it already holds are not refreshed.',
  },
  {
    key: 'CLIENT_ID_METADATA_FETCH_PROXY_URL',
    type: 'text',
    group: 'Security features',
    label: 'Relay for fetching client metadata documents',
    description:
      'Optional `http://host:port` (or `https://`, with `user:password@` if the relay asks for it) of an ' +
      'HTTP CONNECT proxy. When set, client metadata documents and the `jwks_uri` of such a client are fetched through it, so the host that ' +
      'is fetched sees the relay’s address and not this server’s. The address is still resolved and ' +
      'checked here. If the relay cannot be reached the fetch fails; it never falls back to a direct ' +
      'connection. Empty = a direct connection.',
    secret: true,
  },
];
