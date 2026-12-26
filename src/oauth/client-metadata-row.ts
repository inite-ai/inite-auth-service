import type { OAuthClient } from '@prisma/client';
import { dcrSupportedScopes } from './oauth-scopes.registry';
import { MetadataDocumentError } from './contracts/metadata-document.error';
import { type AuthMetadata, authOf } from './client-metadata-auth';

/**
 * What a Client ID Metadata Document may claim (client-metadata-document.ts),
 * bounded the way open DCR is: a public client (PKCE, no secret) or one that
 * authenticates with its own key (client-metadata-auth.ts), authorization_code
 * and refresh_token only, the DCR scope allow-list, never first-party.
 */

const MAX_REDIRECT_URIS = 10;
const ALLOWED_GRANTS = ['authorization_code', 'refresh_token'];
const DEFAULT_SCOPES = ['openid', 'profile', 'email'];

export interface ClientMetadata extends AuthMetadata {
  client_id?: unknown;
  client_name?: unknown;
  client_uri?: unknown;
  logo_uri?: unknown;
  redirect_uris?: unknown;
  grant_types?: unknown;
  response_types?: unknown;
  scope?: unknown;
  policy_uri?: unknown;
  tos_uri?: unknown;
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

/** Draft §4: the document names the URL it was read from, compared as the strings they are. */
function checkIdentity(clientId: string, doc: ClientMetadata): void {
  if (doc.client_id !== clientId)
    throw new MetadataDocumentError('client_id in the document does not match its URL');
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

/**
 * Draft §6: what the document declares and this server does must meet. The
 * authorization endpoint answers `code` only; a document that lists response
 * types and not that one is refused. One that lists none means `code`
 * (RFC 7591 §2).
 */
function checkResponseTypes(doc: ClientMetadata): void {
  if (doc.response_types === undefined) return;
  if (!strings(doc.response_types).includes('code'))
    throw new MetadataDocumentError('response_types must include code');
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
  checkResponseTypes(doc);
  const auth = authOf(doc);
  return {
    name: nameOf(doc),
    redirectUris: redirectsOf(doc),
    allowedGrants: grantsOf(doc),
    allowedScopes: scopesOf(doc),
    // Public only when the document declares no key method (client-metadata-auth.ts).
    isPublic: auth.method === 'none',
    tokenEndpointAuthMethod: auth.method as string,
    jwks: auth.jwks,
    jwksUri: auth.jwksUri,
    metadataDocument: true,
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
    // No secret exists: the client authenticates by PKCE, or with its own key.
    clientSecretHash: '',
    previousSecretHash: null,
    previousSecretExpiresAt: null,
    companyId: null,
    allowedAudiences: [],
    customClaims: null,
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
