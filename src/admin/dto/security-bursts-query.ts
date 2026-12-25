/**
 * Query of the GET /admin/security-events/bursts/* routes.
 *
 * An interface (not a class DTO) so the global ValidationPipe's
 * forbidNonWhitelisted doesn't 400 on unknown query params (as
 * security-events-query.ts).
 */
export interface SecurityBurstsQuery {
  /** How far back to count: a duration (`10m`, `1h`, `7d`), one minute to seven days. Default `1h`. */
  window?: string;
  /** How many rows, 1 to 100. Default 20. */
  limit?: string;
  /** Only rows whose count reaches this (addresses, or refusals). Each route has its default. */
  min?: string;
  /** `sources` only: `network` (default) or `address`. */
  by?: string;
  /** `new-accounts` only: how old an account may be to count as new (`7d` by default, at most `30d`). */
  age?: string;
}
