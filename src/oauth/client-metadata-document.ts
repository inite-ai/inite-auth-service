import { Logger } from '@nestjs/common';
import { OAuthClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { BlockedFetch, safeFetch, SafeFetchOptions } from '../common/safe-fetch';
import { dcrSupportedScopes } from './oauth-scopes.registry';
import { MetadataDocumentError } from './contracts/metadata-document.error';
import { resemblesFirstParty } from './dcr-policy.service';

export { MetadataDocumentError };
export { isMetadataDocumentClientId } from './client-id-url';

/**
 * OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document,
 * the client registration MCP 2026-07-28 prefers over RFC 7591 DCR).
 *
 * The client_id IS an https URL; the document at that URL describes the
 * client. Nothing is registered ahead of time: the first /authorize names
 * the URL, we fetch the document, check it and keep a row for it, so the
 * rest of the server (redirect checks, consent, codes, tokens) treats it as
 * any other client. The row is refreshed when the document's cache lifetime
 * runs out.
 *
 * What a document may claim is bounded the way open DCR is: a public client
 * (PKCE, no secret), authorization_code and refresh_token only, the DCR scope
 * allow-list, never first-party - so the person always sees the consent
 * screen with the client's name. The URL is fetched only through safeFetch
 * (https, public addresses, no redirects, small body), because anyone can
 * name any URL.
 */

const MAX_DOCUMENT_BYTES = 16 * 1024;
const FETCH_TIMEOUT_MS = 3000;
const MIN_TTL_MS = 5 * 60 * 1000;
const MAX_TTL_MS = 24 * 3600 * 1000;
const MAX_REDIRECT_URIS = 10;
const MAX_CACHED = 1000;
const ALLOWED_GRANTS = ['authorization_code', 'refresh_token'];
const DEFAULT_SCOPES = ['openid', 'profile', 'email'];

interface ClientMetadata {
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

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const httpsOrNull = (v: unknown): string | null => (typeof v === 'string' && v.startsWith('https://') ? v.slice(0, 2048) : null);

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

/** Cache-Control max-age, clamped: a document is re-read at least daily and at most every 5 minutes. */
function ttlOf(cacheControl: string | string[] | undefined): number {
  const header = Array.isArray(cacheControl) ? cacheControl.join(',') : (cacheControl ?? '');
  const maxAge = /max-age=(\d+)/i.exec(header);
  const ms = maxAge ? Number(maxAge[1]) * 1000 : MIN_TTL_MS;
  return Math.min(Math.max(ms, MIN_TTL_MS), MAX_TTL_MS);
}

function checkIdentity(clientId: string, doc: ClientMetadata): void {
  if (doc.client_id !== clientId) throw new MetadataDocumentError('client_id in the document does not match its URL');
  const method = doc.token_endpoint_auth_method ?? 'none';
  if (method !== 'none') throw new MetadataDocumentError('only public clients (token_endpoint_auth_method "none") may use a metadata document');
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
  const grants = asked.length ? asked.filter((g) => ALLOWED_GRANTS.includes(g)) : [...ALLOWED_GRANTS];
  if (!grants.includes('authorization_code')) throw new MetadataDocumentError('grant_types must include authorization_code');
  return [...new Set(grants)];
}

/** Only what open registration may ask for (oauth-scopes.registry.ts). */
function scopesOf(doc: ClientMetadata): string[] {
  const supported = new Set(dcrSupportedScopes());
  const scopes = typeof doc.scope === 'string' ? doc.scope.split(/\s+/).filter((s) => supported.has(s)) : [];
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

/** What the registry needs beyond the table: the switches, and a name check. */
export interface MetadataDocumentPolicy {
  /** CLIENT_ID_METADATA_DOCUMENTS_ENABLED. */
  enabled(): boolean;
  /** CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS, lower-case host names. */
  deniedHosts(): string[];
  /** How many new document clients a day may bring (DCR_DAILY_CAP). */
  dailyCap(): number;
}

const OPEN_POLICY: MetadataDocumentPolicy = { enabled: () => true, deniedHosts: () => [], dailyCap: () => 500 };

/** Is `host` a denied host or a subdomain of one? */
export function isDeniedHost(host: string, denied: readonly string[]): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  return denied.some((entry) => {
    const d = entry.trim().toLowerCase().replace(/^\*?\./, '').replace(/\.$/, '');
    return d.length > 0 && (name === d || name.endsWith(`.${d}`));
  });
}

/** A row a document may refresh: one a document made (public, no secret in use). */
function madeFromDocument(row: Pick<OAuthClient, 'isPublic' | 'tokenEndpointAuthMethod'>): boolean {
  return row.isPublic === true && row.tokenEndpointAuthMethod === 'none';
}

/**
 * May the document rewrite this row? Not a suspended one: its document is
 * not fetched and nothing is rewritten; the caller reads the row and refuses
 * it (client-suspension.ts).
 */
function refreshable(row: Pick<OAuthClient, 'isPublic' | 'tokenEndpointAuthMethod' | 'suspendedAt'>): boolean {
  return madeFromDocument(row) && !row.suspendedAt;
}

export class ClientMetadataDocuments {
  private readonly logger = new Logger(ClientMetadataDocuments.name);
  /** client_id URL -> when its row must be re-read from the document. */
  private readonly freshUntil = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly fetchOptions: Partial<SafeFetchOptions> = {},
    private readonly policy: MetadataDocumentPolicy = OPEN_POLICY,
  ) {}

  /**
   * Make sure the row for this client_id reflects its current document.
   * A fetch that fails keeps a row still within its lifetime; past it, the
   * client is refused rather than served from a stale document. Nothing is
   * remembered about a document that was refused (draft §4.4).
   *
   * The switch and the host deny-list are read on every call, before the
   * cache: turning either on takes effect at once, also for a client whose
   * document was read a minute ago.
   */
  async ensure(clientId: string): Promise<OAuthClient | null> {
    if (!this.policy.enabled()) throw new MetadataDocumentError('client metadata documents are not accepted here');
    if (isDeniedHost(new URL(clientId).hostname, this.policy.deniedHosts())) {
      throw new MetadataDocumentError('this client_id host is not accepted here');
    }
    const until = this.freshUntil.get(clientId);
    if (until && until > Date.now()) return null; // the caller reads the row
    const existing = await this.prisma.oAuthClient.findUnique({ where: { clientId } });
    // A client registered another way under a URL-shaped id keeps its registration.
    if (existing && !refreshable(existing)) return null;
    if (!existing) await this.assertUnderDailyCap();
    const doc = await this.fetchDocument(clientId);
    const row = rowFromDocument(clientId, doc.body);
    await this.assertNameAllowed(row.name);
    const client = existing
      ? await this.prisma.oAuthClient.update({ where: { clientId }, data: row })
      : await this.prisma.oAuthClient.create({
          // A public client authenticates by PKCE: the stored hash opens nothing.
          data: { clientId, clientSecretHash: await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 10), ...row },
        });
    if (this.freshUntil.size >= MAX_CACHED) {
      const oldest = this.freshUntil.keys().next().value;
      if (oldest !== undefined) this.freshUntil.delete(oldest);
    }
    this.freshUntil.set(clientId, Date.now() + doc.ttlMs);
    return client;
  }

  /** The name rule of open registration (dcr-policy.service.ts): not one of the deployment's own. */
  private async assertNameAllowed(name: string): Promise<void> {
    const own = await this.prisma.oAuthClient.findMany({
      where: { firstParty: true, NOT: [{ clientId: { startsWith: 'dcr_' } }, { clientId: { startsWith: 'https://' } }] },
      select: { clientId: true, name: true },
    });
    if (resemblesFirstParty(name, own.flatMap((c) => [c.clientId, c.name]))) {
      throw new MetadataDocumentError('client_name resembles one of this server’s own applications');
    }
  }

  /** New document clients are bounded per day, like open registration; the table is the count. */
  private async assertUnderDailyCap(): Promise<void> {
    const today = await this.prisma.oAuthClient.count({
      where: { clientId: { startsWith: 'https://' }, createdAt: { gt: new Date(Date.now() - 86400 * 1000) } },
    });
    if (today >= this.policy.dailyCap()) {
      throw new MetadataDocumentError('too many new clients today; try again tomorrow');
    }
  }

  private async fetchDocument(clientId: string): Promise<{ body: ClientMetadata; ttlMs: number }> {
    try {
      const res = await safeFetch(clientId, {
        requireHttps: true,
        maxRedirects: 0,
        maxBytes: MAX_DOCUMENT_BYTES,
        timeoutMs: FETCH_TIMEOUT_MS,
        json: true,
        headers: { Accept: 'application/json' },
        ...this.fetchOptions,
      });
      if (res.status !== 200) throw new MetadataDocumentError(`the document answered HTTP ${res.status}`);
      const body = res.json<ClientMetadata>();
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new MetadataDocumentError('the document is not a JSON object');
      return { body, ttlMs: ttlOf(res.headers['cache-control']) };
    } catch (err) {
      if (err instanceof MetadataDocumentError) throw err;
      const why = err instanceof BlockedFetch ? err.message : 'could not be fetched';
      this.logger.warn(`client metadata document refused: ${why}`);
      throw new MetadataDocumentError(`the client metadata document ${why}`);
    }
  }
}
