import type { DocumentRow } from './client-metadata-row';

const MAX_KEPT = 1000;
/** How long past its lifetime a document may stand in while its host cannot be reached. */
export const STALE_FOR_MS = 24 * 3600 * 1000;
const STALE_NOTE_EVERY_MS = 10 * 60 * 1000;

interface Kept {
  until: number;
  row: DocumentRow;
  /** When serving it past its lifetime was last written down. */
  notedAt?: number;
}

/**
 * What the documents this process read and accepted said, by client_id URL
 * (client-metadata-document.ts). Kept in this process only: a restart
 * forgets all of it.
 *
 * An entry is current for the document's cache lifetime. For 24 hours after
 * that it is still held, for one use: to stand in when the document cannot
 * be reached (`stale`). It is dropped when its host answers with anything
 * that is not accepted, so an older document never outlives a newer answer.
 * One entry per client_id URL, the whole URL being the key.
 */
export class KeptDocuments {
  private readonly byClientId = new Map<string, Kept>();

  /** The document, inside its cache lifetime. */
  current(clientId: string, now: number = Date.now()): DocumentRow | undefined {
    const kept = this.byClientId.get(clientId);
    return kept && kept.until > now ? kept.row : undefined;
  }

  /**
   * The document, past its cache lifetime by no more than 24 hours.
   * `note` is true once every ten minutes per client: that is how often
   * serving it is written down.
   */
  stale(
    clientId: string,
    now: number = Date.now(),
  ): { row: DocumentRow; note: boolean; pastMs: number } | undefined {
    const kept = this.byClientId.get(clientId);
    if (!kept) return undefined;
    const pastMs = now - kept.until;
    if (pastMs >= STALE_FOR_MS) {
      this.byClientId.delete(clientId);
      return undefined;
    }
    const note = kept.notedAt === undefined || now - kept.notedAt >= STALE_NOTE_EVERY_MS;
    if (note) kept.notedAt = now;
    return { row: kept.row, note, pastMs: Math.max(pastMs, 0) };
  }

  keep(clientId: string, row: DocumentRow, ttlMs: number): void {
    this.byClientId.delete(clientId);
    if (this.byClientId.size >= MAX_KEPT) {
      const oldest = this.byClientId.keys().next().value;
      if (oldest !== undefined) this.byClientId.delete(oldest);
    }
    this.byClientId.set(clientId, { until: Date.now() + ttlMs, row });
  }

  drop(clientId: string): void {
    this.byClientId.delete(clientId);
  }
}
