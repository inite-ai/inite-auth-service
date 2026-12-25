/**
 * How many documents of clients this server keeps no row for may be read
 * (client-metadata-fetch.ts): a few a minute per source address, and a
 * bound on all sources together. Kept in this process.
 */
export interface FetchLimits {
  /** First reads of a new client one source address may cause per window. */
  perSource: number;
  /** First reads of new clients per window, whoever asks. */
  overall: number;
  windowMs: number;
}
export const DEFAULT_FETCH_LIMITS: FetchLimits = { perSource: 5, overall: 30, windowMs: 60_000 };

/** A fixed window of first reads: per source, and overall. Kept in this process. */
export class FetchBudget {
  private since = 0;
  private total = 0;
  private readonly bySource = new Map<string, number>();

  constructor(private readonly limits: FetchLimits = DEFAULT_FETCH_LIMITS) {}

  /** Take one read for `source`; false when either bound is spent. */
  take(source: string, now: number = Date.now()): boolean {
    if (now - this.since >= this.limits.windowMs) {
      this.since = now;
      this.total = 0;
      this.bySource.clear();
    }
    const mine = this.bySource.get(source) ?? 0;
    if (this.total >= this.limits.overall || mine >= this.limits.perSource) return false;
    // At most `overall` keys: every entry took at least one read of this window.
    this.bySource.set(source, mine + 1);
    this.total += 1;
    return true;
  }
}
