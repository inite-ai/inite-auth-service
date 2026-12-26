import { Logger } from '@nestjs/common';
import { BlockedFetch, safeFetch, SafeFetchOptions } from '../common/safe-fetch';
import { requestContext } from '../common/request-context';
import { MetadataDocumentError } from './contracts/metadata-document.error';
import type { ClientMetadata } from './client-metadata-row';
import { FetchBudget, type FetchLimits } from './client-metadata-budget';
import { type Fetched, RecentFetches } from './client-metadata-refetch';

export { FetchBudget, type FetchLimits } from './client-metadata-budget';

/**
 * Reading a Client ID Metadata Document off the network
 * (client-metadata-document.ts). Anyone can name any URL as a client_id, so:
 *
 *   - https on port 443 only, no credentials in the URL, no redirect followed;
 *   - every address the name resolves to is checked on the socket that
 *     connects (safe-fetch.ts): loopback, private, link-local and metadata
 *     ranges are refused, also through the relay;
 *   - 16 KiB, 3 seconds, and the answer must say it is JSON;
 *   - nothing of ours is sent: no cookie, no credential, a fixed User-Agent;
 *   - a URL is fetched at most once a minute, whatever it answered (the
 *     re-fetch limit of draft §6.2), and reading the document of a client
 *     this server keeps no row for is bounded per source address and overall;
 *   - with CLIENT_ID_METADATA_FETCH_PROXY_URL set the request leaves through
 *     that relay, and fails when the relay does.
 */

const MAX_DOCUMENT_BYTES = 16 * 1024;
const FETCH_TIMEOUT_MS = 3000;
const MIN_TTL_MS = 5 * 60 * 1000;
const MAX_TTL_MS = 24 * 3600 * 1000;
/** Says what the request is for and nothing about who sends it. */
export const METADATA_USER_AGENT = 'oauth-client-metadata-fetch/1.0';

/** Cache-Control max-age, clamped: a document is re-read at least daily and at most every 5 minutes. */
export function ttlOf(cacheControl: string | string[] | undefined): number {
  const header = Array.isArray(cacheControl) ? cacheControl.join(',') : (cacheControl ?? '');
  const maxAge = /max-age=(\d+)/i.exec(header);
  const ms = maxAge ? Number(maxAge[1]) * 1000 : MIN_TTL_MS;
  return Math.min(Math.max(ms, MIN_TTL_MS), MAX_TTL_MS);
}

export interface FetcherOptions {
  fetchOptions?: Partial<SafeFetchOptions>;
  /** CLIENT_ID_METADATA_FETCH_PROXY_URL, read on every fetch. */
  proxyUrl?: () => string;
  limits?: FetchLimits;
}

export class MetadataDocumentFetcher {
  private readonly logger = new Logger(MetadataDocumentFetcher.name);
  private readonly recent = new RecentFetches();
  private readonly budget: FetchBudget;

  constructor(private readonly options: FetcherOptions = {}) {
    this.budget = new FetchBudget(options.limits);
  }

  /**
   * The document at `clientId`. `firstRead`: this server keeps no row for the
   * client, so the read counts against the bounds on new clients. A URL
   * fetched less than a minute ago is not fetched again: the caller gets what
   * that fetch gave. Being over a bound is not an outcome of a fetch and is
   * not kept.
   */
  async fetch(clientId: string, firstRead: boolean): Promise<Fetched> {
    const recent = this.recent.of(clientId);
    if (recent instanceof MetadataDocumentError) throw recent;
    if (recent) return recent;
    if (firstRead && !this.budget.take(requestContext.get()?.ip ?? 'unknown')) {
      throw new MetadataDocumentError(
        'too many new client metadata documents are being read; try again in a minute',
        'rate_limited',
      );
    }
    try {
      const fetched = await this.read(clientId);
      this.recent.note(clientId, fetched);
      return fetched;
    } catch (err) {
      if (err instanceof MetadataDocumentError) this.recent.note(clientId, err);
      throw err;
    }
  }

  private async read(clientId: string): Promise<Fetched> {
    try {
      const res = await safeFetch(clientId, {
        requireHttps: true,
        ports: [443],
        maxRedirects: 0,
        maxBytes: MAX_DOCUMENT_BYTES,
        timeoutMs: FETCH_TIMEOUT_MS,
        json: true,
        headers: { accept: 'application/json', 'user-agent': METADATA_USER_AGENT },
        proxy: this.options.proxyUrl?.() || undefined,
        ...this.options.fetchOptions,
      });
      if (res.status !== 200)
        throw new MetadataDocumentError(
          `the document answered HTTP ${res.status}`,
          'document_unreachable',
        );
      if (!res.headers['content-type'])
        throw new MetadataDocumentError('the document is not served as JSON');
      return { body: objectOf(res.body), ttlMs: ttlOf(res.headers['cache-control']) };
    } catch (err) {
      if (err instanceof MetadataDocumentError) throw err;
      // What the relay did is the operator's to read, not the caller's.
      const told = err instanceof BlockedFetch && err.reason !== 'proxy';
      const why = told ? err.message : 'could not be fetched';
      this.logger.warn(
        `client metadata document refused: ${err instanceof BlockedFetch ? err.message : why}`,
      );
      throw new MetadataDocumentError(
        `the client metadata document ${why}`,
        'document_unreachable',
      );
    }
  }
}

function objectOf(raw: Buffer): ClientMetadata {
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new MetadataDocumentError('the document is not JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new MetadataDocumentError('the document is not a JSON object');
  return body as ClientMetadata;
}
