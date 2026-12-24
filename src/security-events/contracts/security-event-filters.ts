import type { SecurityEventOutcome } from '../catalogue';

/** What the operator's read of recent security events may be narrowed by. */
export interface SecurityEventFilters {
  event?: string;
  door?: string;
  /** The OAuth client: the one the event names, or the one that acted. */
  clientId?: string;
  /** An account: the one the event concerns, the one that acted, or the one an agent acted for. */
  userId?: string;
  outcome?: SecurityEventOutcome;
  since?: Date;
  until?: Date;
  page?: number;
  limit?: number;
}
