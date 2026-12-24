/**
 * Query filters for GET /admin/security-events.
 *
 * An interface (not a class DTO) so the global ValidationPipe's
 * forbidNonWhitelisted doesn't 400 on unknown query params (as
 * audit-log-query.ts).
 */
export interface SecurityEventsQuery {
  /** Catalogue name, e.g. `signin.refused`. */
  event?: string;
  /** Sign-in or sign-up method: password, passkey, magic-link, … */
  door?: string;
  clientId?: string;
  /** A user id: the account concerned, the one that acted, or the one an agent acted for. */
  userId?: string;
  /** success | failure | refused */
  outcome?: string;
  since?: string;
  until?: string;
  page?: string;
  limit?: string;
}
