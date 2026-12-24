import type { SettingsService } from '../common/settings/settings.service';
import { settingDef } from '../common/settings/settings.registry';
import type { MetadataDocumentPolicy } from './client-metadata-document';
import { DCR_DAILY_CAP } from './dcr-policy.service';

export const CLIENT_ID_METADATA_DOCUMENTS_ENABLED = 'CLIENT_ID_METADATA_DOCUMENTS_ENABLED';
export const CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS = 'CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS';
const DEFAULT_DAILY_CAP = 500;

/** Are Client ID Metadata Documents accepted (on when unset, and when there are no settings to ask)? */
export function metadataDocumentsEnabled(settings: SettingsService | undefined): boolean {
  if (!settings) return settingDef(CLIENT_ID_METADATA_DOCUMENTS_ENABLED)?.default === 'true';
  return settings.flag(CLIENT_ID_METADATA_DOCUMENTS_ENABLED);
}

/**
 * The runtime switches of client-metadata-document.ts, read on every use so a
 * change in Admin → Settings applies to the next request.
 */
export function metadataDocumentPolicy(settings: SettingsService | undefined): MetadataDocumentPolicy {
  return {
    enabled: () => metadataDocumentsEnabled(settings),
    deniedHosts: () =>
      (settings?.value(CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS, '') ?? '')
        .split(',')
        .map((host) => host.trim())
        .filter(Boolean),
    // The same number open registration is held to, counted separately.
    dailyCap: () => {
      const n = Number.parseInt(settings?.value(DCR_DAILY_CAP, '') ?? '', 10);
      return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CAP;
    },
  };
}
