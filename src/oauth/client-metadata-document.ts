import { Logger } from '@nestjs/common';
import { OAuthClient, Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import type { SafeFetchOptions } from '../common/safe-fetch';
import { MetadataDocumentError } from './contracts/metadata-document.error';
import { resemblesFirstParty } from './dcr-policy.service';
import { hostRefusal, isAllowedHost, isDeniedHost, type MetadataDocumentMode } from './client-metadata-hosts';
import { type FetchLimits, MetadataDocumentFetcher } from './client-metadata-fetch';
import { KeptDocuments } from './client-metadata-kept';
import { type DocumentRow, rowFromDocument } from './client-metadata-row';
import { emitSecurityEvent } from '../security-events/emit';
import { hostOfClientId } from './client-metadata-hosts';

export { MetadataDocumentError };
export { isMetadataDocumentClientId } from './client-id-url';
export { isAllowedHost, isDeniedHost } from './client-metadata-hosts';
export { rowFromDocument, unstoredClient, type DocumentRow } from './client-metadata-row';

/**
 * OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document,
 * the client registration MCP 2026-07-28 prefers over RFC 7591 DCR).
 *
 * The client_id IS an https URL; the document at that URL describes the
 * client. Nothing is registered ahead of time: the first /authorize names
 * the URL, we fetch the document and check it. What it says is held in
 * memory for the document's cache lifetime and no row is written: a URL
 * anyone can name is not a client until a person approves it. The row is
 * created when the first authorization code is issued (after the consent
 * screen), so the rest of the server (codes, tokens, consents) has the row
 * it refers to. From then on the row is refreshed when the document's cache
 * lifetime runs out. Only a row a document made is refreshed
 * (`metadataDocument`): a client registered another way under a URL-shaped id
 * is never rewritten.
 *
 * A document may declare that its client authenticates with its own key
 * (client-metadata-auth.ts). Such a client is not public, and a later
 * document that declares no key method does not make it public again: that
 * read is refused (`auth_method_downgrade`) and the row stays as it was.
 *
 * Which hosts are read at all is CLIENT_ID_METADATA_DOCUMENT_MODE
 * (client-metadata-hosts.ts): by default only the listed ones, and a host
 * that is not listed is refused before anything is fetched. What a document
 * may claim is in client-metadata-row.ts; how it is fetched, in
 * client-metadata-fetch.ts.
 */

/** What the registry needs beyond the table: the switches. Read on every use. */
export interface MetadataDocumentPolicy {
  /** CLIENT_ID_METADATA_DOCUMENT_MODE; `off` also when CLIENT_ID_METADATA_DOCUMENTS_ENABLED is false. */
  mode(): MetadataDocumentMode;
  /** CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS. */
  deniedHosts(): string[];
  /** CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS: exact hosts and `*.suffix` entries. */
  allowedHosts(): string[];
  /** How many new document clients a day may bring (DCR_DAILY_CAP). */
  dailyCap(): number;
  /** CLIENT_ID_METADATA_FETCH_PROXY_URL, or empty for a direct connection. */
  proxyUrl(): string;
}

export interface MetadataDocumentsOptions {
  /** safeFetch options; tests point the fetch at a local stand-in. */
  fetchOptions?: Partial<SafeFetchOptions>;
  limits?: FetchLimits;
  /** The pause before the second try of a fetch and the time both tries share; tests shorten them. */
  retry?: { pauseMs?: number; budgetMs?: number };
}

type StoredRow = Pick<OAuthClient, 'metadataDocument' | 'tokenEndpointAuthMethod' | 'suspendedAt'>;

/**
 * May the document rewrite this row? Only a row a document made, public or
 * not. Not a suspended one: its document is not fetched and nothing is
 * rewritten; the caller reads the row and refuses it (client-suspension.ts).
 */
function refreshable(row: StoredRow): boolean {
  return row.metadataDocument === true && !row.suspendedAt;
}

/** What Prisma writes for a row: an absent JWK Set is the JSON null of the column. */
const columnsOf = (row: DocumentRow) => ({ ...row, jwks: row.jwks ?? Prisma.JsonNull });

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

export class ClientMetadataDocuments {
  private readonly logger = new Logger(ClientMetadataDocuments.name);
  /** What the documents read by this process said (client-metadata-kept.ts). */
  private readonly kept = new KeptDocuments();
  private readonly fetcher: MetadataDocumentFetcher;

  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: MetadataDocumentPolicy,
    options: MetadataDocumentsOptions = {},
  ) {
    this.fetcher = new MetadataDocumentFetcher({ ...options, proxyUrl: () => policy.proxyUrl() });
  }

  /**
   * What the document of this client_id says now, or null when the stored
   * row is what the client is (a client registered another way under a
   * URL-shaped id; a suspended one; one on a host that is no longer read).
   * Writes nothing for a client that has no row; refreshes the row of one
   * that has.
   *
   * The mode and both host lists are read on every call, before the cache:
   * a change takes effect at once, also for a document read a minute ago.
   * The URL is fetched at most once a minute (client-metadata-fetch.ts), so
   * it is not read on every request.
   *
   * Past the document's lifetime it is read again. When that read gets no
   * answer (a timeout, a failed connection, a 5xx: `document_unavailable`),
   * the document this process accepted last stands in for up to 24 hours
   * more (`serveStale`). Never when the host answered: a document that is
   * accepted replaces the old one, and one that is refused, or a 4xx, ends
   * it. Never for a client_id this process holds no accepted document of.
   */
  async resolve(clientId: string): Promise<DocumentRow | null> {
    const host = new URL(clientId).hostname;
    const mode = this.policy.mode();
    if (mode === 'off')
      throw new MetadataDocumentError(
        'client metadata documents are not accepted here',
        'documents_disabled',
      );
    if (isDeniedHost(host, this.policy.deniedHosts())) {
      throw new MetadataDocumentError('this client_id host is not accepted here', 'host_denied');
    }
    const read = mode === 'open' || isAllowedHost(host, this.policy.allowedHosts());
    const current = read ? this.kept.current(clientId) : undefined;
    if (current) return current;
    const existing = await this.prisma.oAuthClient.findUnique({ where: { clientId } });
    // A client registered another way under a URL-shaped id keeps its registration.
    if (existing && !refreshable(existing)) return null;
    if (!read) {
      // Nothing is fetched from a host that is not listed. A client people
      // already approved keeps working from its row, as it was last read.
      if (existing && (await this.inUse(clientId))) return null;
      throw new MetadataDocumentError(
        'this client_id host is not on the list of client hosts accepted here',
        'host_not_allowed',
      );
    }
    return this.read(clientId, existing);
  }

  /**
   * Keep a row for a client that is about to be given its first
   * authorization code. Does nothing when the row is there. True when it
   * wrote one.
   */
  async persist(clientId: string): Promise<boolean> {
    const stored = await this.prisma.oAuthClient.findUnique({
      where: { clientId },
      select: { id: true },
    });
    if (stored) return false;
    const row = await this.resolve(clientId);
    if (!row) return false;
    await this.assertUnderDailyCap();
    try {
      await this.prisma.oAuthClient.create({
        // The client authenticates by PKCE or with its key: the stored hash opens nothing.
        data: {
          clientId,
          clientSecretHash: await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 10),
          ...columnsOf(row),
        },
      });
    } catch (err) {
      // Two approvals at once: the other one wrote it.
      if (isUniqueViolation(err)) return false;
      throw err;
    }
    return true;
  }

  private async read(clientId: string, stored: StoredRow | null): Promise<DocumentRow> {
    try {
      return await this.refresh(clientId, stored);
    } catch (err) {
      if (!(err instanceof MetadataDocumentError)) throw err;
      if (err.reason === 'document_unavailable') {
        const stale = await this.serveStale(clientId, stored);
        if (stale) return stale;
      } else if (err.reason !== 'rate_limited') {
        // The host answered and the answer is not accepted: the older document ends here.
        this.kept.drop(clientId);
      }
      throw err;
    }
  }

  private async refresh(clientId: string, stored: StoredRow | null): Promise<DocumentRow> {
    const doc = await this.fetcher.fetch(clientId, !stored);
    const row = rowFromDocument(clientId, doc.body);
    await this.assertAcceptable(row, stored);
    if (stored) await this.prisma.oAuthClient.update({ where: { clientId }, data: columnsOf(row) });
    this.kept.keep(clientId, row, doc.ttlMs);
    return row;
  }

  /** What this server decides about a document that was read: decided on every read, also of a kept one. */
  private async assertAcceptable(row: DocumentRow, stored: StoredRow | null): Promise<void> {
    this.assertKeysFetchable(row);
    if (stored) assertNoDowngrade(stored, row);
    await this.assertNameAllowed(row.name);
  }

  /**
   * The document this process accepted last, when it is past its lifetime
   * by no more than 24 hours; undefined when there is none. It is held to
   * today's rules before it is served, nothing is written to the row, and
   * serving it is a `client.metadata.stale_served` event (the host only),
   * at most one every ten minutes per client.
   */
  private async serveStale(clientId: string, stored: StoredRow | null): Promise<DocumentRow | undefined> {
    const stale = this.kept.stale(clientId);
    if (!stale) return undefined;
    await this.assertAcceptable(stale.row, stored);
    if (stale.note) {
      const host = hostOfClientId(clientId);
      const pastSeconds = Math.round(stale.pastMs / 1000);
      this.logger.warn(`client metadata document unavailable, the last accepted one is served: host=${host} past_lifetime_s=${pastSeconds}`);
      emitSecurityEvent({ event: 'client.metadata.stale_served', details: { host, pastSeconds } });
    }
    return stale.row;
  }

  /**
   * A `jwks_uri` is one more URL the client chose and this server would
   * fetch: its host is held to the same lists as the host of the client_id.
   * Checked again when the keys are fetched (client-jwks.service.ts).
   */
  private assertKeysFetchable(row: DocumentRow): void {
    const refused = row.jwksUri ? hostRefusal(new URL(row.jwksUri).hostname, this.policy) : null;
    if (refused === 'host_denied') {
      throw new MetadataDocumentError('the jwks_uri host is not accepted here', refused);
    }
    if (refused) {
      throw new MetadataDocumentError(
        'the jwks_uri host is not on the list of client hosts accepted here',
        refused,
      );
    }
  }

  /** Has anybody approved this client, or does it hold a token or an agent? */
  private async inUse(clientId: string): Promise<boolean> {
    const used = await this.prisma.oAuthClient.findFirst({
      where: {
        clientId,
        OR: [{ consents: { some: {} } }, { refreshTokens: { some: {} } }, { agents: { some: {} } }],
      },
      select: { id: true },
    });
    return !!used;
  }

  /** The name rule of open registration (dcr-policy.service.ts): not one of the deployment's own. */
  private async assertNameAllowed(name: string): Promise<void> {
    const own = await this.prisma.oAuthClient.findMany({
      where: {
        firstParty: true,
        NOT: [{ clientId: { startsWith: 'dcr_' } }, { clientId: { startsWith: 'https://' } }],
      },
      select: { clientId: true, name: true },
    });
    if (
      resemblesFirstParty(
        name,
        own.flatMap((c) => [c.clientId, c.name]),
      )
    ) {
      throw new MetadataDocumentError(
        'client_name resembles one of this server’s own applications',
        'name_reserved',
      );
    }
  }

  /** New document clients are bounded per day, like open registration; the table is the count. */
  private async assertUnderDailyCap(): Promise<void> {
    const today = await this.prisma.oAuthClient.count({
      where: {
        clientId: { startsWith: 'https://' },
        createdAt: { gt: new Date(Date.now() - 86400 * 1000) },
      },
    });
    if (today >= this.policy.dailyCap()) {
      throw new MetadataDocumentError(
        'too many new clients today; try again tomorrow',
        'daily_cap',
      );
    }
  }
}

/**
 * Draft §10.5: a change of the authentication method is a change of trust. A
 * client that authenticated with its key is not made a public one by what its
 * URL serves later: whoever controls the URL alone would then be the client.
 */
function assertNoDowngrade(stored: StoredRow, row: DocumentRow): void {
  if (stored.tokenEndpointAuthMethod === 'private_key_jwt' && row.tokenEndpointAuthMethod === 'none') {
    const refused = new MetadataDocumentError(
      'the document no longer declares private_key_jwt for a client that authenticates with it',
      'auth_method_downgrade',
    );
    refused.methods = { from: stored.tokenEndpointAuthMethod, to: row.tokenEndpointAuthMethod };
    throw refused;
  }
}
