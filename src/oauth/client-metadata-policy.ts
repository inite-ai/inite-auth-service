import type { SettingsService } from '../common/settings/settings.service';
import { settingDef } from '../common/settings/settings.registry';
import type { MetadataDocumentPolicy } from './client-metadata-document';
import { METADATA_DOCUMENT_MODES, type MetadataDocumentMode } from './client-metadata-hosts';
import { DCR_DAILY_CAP } from './dcr-policy.service';

export const CLIENT_ID_METADATA_DOCUMENTS_ENABLED = 'CLIENT_ID_METADATA_DOCUMENTS_ENABLED';
export const CLIENT_ID_METADATA_DOCUMENT_MODE = 'CLIENT_ID_METADATA_DOCUMENT_MODE';
export const CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS =
  'CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS';
export const CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS = 'CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS';
export const CLIENT_ID_METADATA_FETCH_PROXY_URL = 'CLIENT_ID_METADATA_FETCH_PROXY_URL';
const DEFAULT_DAILY_CAP = 500;

/** The effective value of a setting, or the registry's default (also when there are no settings to ask). */
function effective(settings: SettingsService | undefined, key: string): string {
  const fallback = settingDef(key)?.default ?? '';
  return (settings?.value(key, fallback) ?? fallback).trim();
}

const list = (value: string): string[] =>
  value
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);

/**
 * `off` when the older switch is off, whatever the mode says; otherwise the
 * mode, and the registry default (`allowlist`) for a value that is not one.
 */
export function metadataDocumentMode(settings: SettingsService | undefined): MetadataDocumentMode {
  const on = settings
    ? settings.flag(CLIENT_ID_METADATA_DOCUMENTS_ENABLED)
    : settingDef(CLIENT_ID_METADATA_DOCUMENTS_ENABLED)?.default === 'true';
  if (!on) return 'off';
  const mode = effective(settings, CLIENT_ID_METADATA_DOCUMENT_MODE) as MetadataDocumentMode;
  return METADATA_DOCUMENT_MODES.includes(mode) ? mode : 'allowlist';
}

/** Are Client ID Metadata Documents accepted at all (what discovery advertises)? */
export function metadataDocumentsEnabled(settings: SettingsService | undefined): boolean {
  return metadataDocumentMode(settings) !== 'off';
}

/**
 * The runtime switches of client-metadata-document.ts, read on every use so a
 * change in Admin → Settings applies to the next request.
 */
export function metadataDocumentPolicy(
  settings: SettingsService | undefined,
): MetadataDocumentPolicy {
  return {
    mode: () => metadataDocumentMode(settings),
    deniedHosts: () => list(effective(settings, CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS)),
    // An emptied list is the default list: `off` is how nothing is accepted.
    allowedHosts: () => {
      const set = list(effective(settings, CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS));
      return set.length
        ? set
        : list(settingDef(CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS)?.default ?? '');
    },
    // The same number open registration is held to, counted separately.
    dailyCap: () => {
      const n = Number.parseInt(settings?.value(DCR_DAILY_CAP, '') ?? '', 10);
      return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CAP;
    },
    proxyUrl: () => effective(settings, CLIENT_ID_METADATA_FETCH_PROXY_URL),
  };
}
