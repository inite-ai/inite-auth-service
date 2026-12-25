import type { OAuthClient } from '@prisma/client';
import { dcrSupportedScopes } from './oauth-scopes.registry';
import { MetadataDocumentError } from './contracts/metadata-document.error';

/**
 * What a Client ID Metadata Document may claim (client-metadata-document.ts),
 * bounded the way open DCR is: a public client (PKCE, no secret),
 * authorization_code and refresh_token only, the DCR scope allow-list, never
 * first-party.
 */

const MAX_REDIRECT_URIS = 10;
const ALLOWED_GRANTS = ['authorization_code', 'refresh_token'];
const DEFAULT_SCOPES = ['openid', 'profile', 'email'];

export interface ClientMetadata {
  client_id?: unknown;
  client_name?: unknown;
  client_uri?: unknown;
  logo_uri?: unknown;
  redirect_uris?: unknown;
  grant_types?: unknown;
  scope?: unknown;
  token_endpoint_auth_method?: unknown;
  policy_uri?: unknown;
  tos_uri?: unknown;
  client_secret?: unknown;
  client_secret_expires_at?: unknown;
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const httpsOrNull = (v: unknown): string | null =>
  typeof v === 'string' && v.startsWith('https://') ? v.slice(0, 2048) : null;

/** A redirect a document may name: https, or a loopback for native apps (RFC 8252 §7.3). */
function validRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname);
  } catch {
    return false;
  }
}

function checkIdentity(clientId: string, doc: ClientMetadata): void {
  if (doc.client_id !== clientId)
    throw new MetadataDocumentError('client_id in the document does not match its URL');
  const method = doc.token_endpoint_auth_method ?? 'none';
  if (method !== 'none')
    throw new MetadataDocumentError(
      'only public clients (token_endpoint_auth_method "none") may use a metadata document',
    );
  // §4.1: there is no way to share a secret through a public document.
  if (doc.client_secret !== undefined || doc.client_secret_expires_at !== undefined) {
    throw new MetadataDocumentError('a metadata document must not carry client_secret');
  }
}

function redirectsOf(doc: ClientMetadata): string[] {
  const uris = strings(doc.redirect_uris);
  if (uris.length === 0 || uris.length > MAX_REDIRECT_URIS || !uris.every(validRedirect)) {
    throw new MetadataDocumentError('redirect_uris must list 1-10 https or loopback URLs');
  }
  return uris;
}

function grantsOf(doc: ClientMetadata): string[] {
  const asked = strings(doc.grant_types);
  const grants = asked.length
    ? asked.filter((g) => ALLOWED_GRANTS.includes(g))
    : [...ALLOWED_GRANTS];
  if (!grants.includes('authorization_code'))
    throw new MetadataDocumentError('grant_types must include authorization_code');
  return [...new Set(grants)];
}

/** Only what open registration may ask for (oauth-scopes.registry.ts). */
function scopesOf(doc: ClientMetadata): string[] {
  const supported = new Set(dcrSupportedScopes());
  const scopes =
    typeof doc.scope === 'string' ? doc.scope.split(/\s+/).filter((s) => supported.has(s)) : [];
  return scopes.length ? [...new Set(scopes)] : DEFAULT_SCOPES;
}

/** MCP 2026-07-28 (client registration): client_id, client_name and redirect_uris are required. */
function nameOf(doc: ClientMetadata): string {
  const name = typeof doc.client_name === 'string' ? doc.client_name.trim() : '';
  if (!name) throw new MetadataDocumentError('client_name is required');
  return name.slice(0, 120);
}

/** The row a checked document becomes. Throws MetadataDocumentError with the reason. */
export function rowFromDocument(clientId: string, doc: ClientMetadata) {
  checkIdentity(clientId, doc);
  return {
    name: nameOf(doc),
    redirectUris: redirectsOf(doc),
    allowedGrants: grantsOf(doc),
    allowedScopes: scopesOf(doc),
    isPublic: true,
    tokenEndpointAuthMethod: 'none',
    active: true,
    firstParty: false,
    logoUrl: httpsOrNull(doc.logo_uri),
    privacyPolicyUrl: httpsOrNull(doc.policy_uri),
    termsOfServiceUrl: httpsOrNull(doc.tos_uri),
  };
}

/** The columns a checked document fills. */
export type DocumentRow = ReturnType<typeof rowFromDocument>;

/**
 * The client a document describes while no row is kept for it: nobody has
 * approved it yet, so nothing is stored. It is the row it would become, with
 * every other column at the table's default.
 */
export function unstoredClient(
  clientId: string,
  row: DocumentRow,
  at: Date = new Date(),
): OAuthClient {
  return {
    id: '00000000-0000-0000-0000-000000000000',
    clientId,
    // No secret exists: a public client authenticates by PKCE.
    clientSecretHash: '',
    previousSecretHash: null,
    previousSecretExpiresAt: null,
    companyId: null,
    allowedAudiences: [],
    customClaims: null,
    jwks: null,
    jwksUri: null,
    requestObjectSigningAlg: null,
    tlsClientAuthSubjectDn: null,
    machineOperator: false,
    operatorClaims: false,
    customerLane: false,
    customerLanePrefix: null,
    orgsPrefix: null,
    demoPersonas: null,
    backchannelLogoutUri: null,
    suspendedAt: null,
    suspendedReason: null,
    suspendedBy: null,
    softwareId: null,
    softwareFingerprint: null,
    createdAt: at,
    updatedAt: at,
    ...row,
  };
}
