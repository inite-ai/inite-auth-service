import { MetadataDocumentError } from './contracts/metadata-document.error';
import type { ClientMetadata } from './client-metadata-row';

const REFETCH_AFTER_MS = 60 * 1000;
const MAX_REMEMBERED = 1000;

export type Fetched = { body: ClientMetadata; ttlMs: number };

/**
 * The re-fetch limit. Draft §6.2: an error response is not cached, and a
 * server may limit how often it fetches a URL. What is kept here is that a
 * fetch was made and what it gave, for one minute from that fetch and never
 * longer: a second fetch inside the minute is not made, a fetch after it is.
 * Only an outcome of the fetch itself is kept (the answer, or that there was
 * none). What this server decides about a document that was read (its
 * limits, its lists, its rules on names and on authentication) is decided
 * again on every request and is never kept here.
 */
export class RecentFetches {
  private readonly byUrl = new Map<string, { until: number; got: Fetched | MetadataDocumentError }>();

  of(url: string): Fetched | MetadataDocumentError | undefined {
    const known = this.byUrl.get(url);
    return known && known.until > Date.now() ? known.got : undefined;
  }

  note(url: string, got: Fetched | MetadataDocumentError): void {
    this.byUrl.delete(url);
    if (this.byUrl.size >= MAX_REMEMBERED) {
      const oldest = this.byUrl.keys().next().value;
      if (oldest !== undefined) this.byUrl.delete(oldest);
    }
    this.byUrl.set(url, { until: Date.now() + REFETCH_AFTER_MS, got });
  }
}
