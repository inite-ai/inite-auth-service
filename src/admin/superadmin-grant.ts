import { adminTier, hasSuperadminRole, SUPERADMIN_ROLE } from './admin-scope';
import { isSuperadminHolder } from './last-superadmin';

/** The columns the superadmin CLI reads; `metadata` is the raw JSON column. */
export interface SuperadminRow {
  id: string;
  email: string | null;
  emailVerified: boolean;
  disabledAt: Date | null;
  metadata: unknown;
}

export type GrantPlan =
  | { kind: 'grant'; id: string; metadata: Record<string, unknown> }
  | { kind: 'already'; id: string }
  | { kind: 'refuse'; reason: string };

export function metadataOf(row: Pick<SuperadminRow, 'metadata'>): Record<string, unknown> {
  const raw = row.metadata;
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/**
 * What granting the role to one account would write. The operator names the
 * account twice, by id and by email, and both have to be the same verified
 * row: an address alone can be re-registered, an id alone is easy to mistype.
 */
export function planGrant(
  rows: SuperadminRow[],
  target: { id: string; email: string },
): GrantPlan {
  if (!target.id || !target.email) {
    return { kind: 'refuse', reason: 'both --id and --email are required' };
  }
  const row = rows.find((r) => r.id === target.id);
  if (!row) return { kind: 'refuse', reason: `no account with id ${target.id}` };
  if (row.email !== target.email) {
    return { kind: 'refuse', reason: 'the id and the email are not the same account' };
  }
  if (!row.emailVerified) return { kind: 'refuse', reason: "the account's email is not verified" };
  if (row.disabledAt) return { kind: 'refuse', reason: 'the account is disabled' };

  const metadata = metadataOf(row);
  if (hasSuperadminRole(metadata)) return { kind: 'already', id: row.id };
  const roles = Array.isArray(metadata.roles) ? metadata.roles : [];
  return {
    kind: 'grant',
    id: row.id,
    metadata: { ...metadata, roles: [...roles, SUPERADMIN_ROLE] },
  };
}

/**
 * Whether the role can become the only source of superadmin without locking
 * anybody out. `holders` carry the role on a verified account that is not
 * disabled. `byFlagOnly` are superadmins today by `isSuperadmin` alone: they
 * stop being one when the flag stops counting, unless the role is given
 * first (migration 0046 does that for every such row). `idle` carry the role
 * but cannot use it (unverified or disabled). `unscoped` are marked `admin`
 * with no company: they have no access today either.
 *
 * `ok` is what a deploy checks: somebody can still reach the console. A
 * database with no admin at all passes (create-admin runs after the first
 * boot).
 */
export function preflight(rows: SuperadminRow[]): {
  ok: boolean;
  holders: SuperadminRow[];
  byFlagOnly: SuperadminRow[];
  idle: SuperadminRow[];
  unscoped: SuperadminRow[];
} {
  const tierOf = (r: SuperadminRow) => adminTier(metadataOf(r));
  const holders = rows.filter(isSuperadminHolder);
  const byFlagOnly = rows.filter((r) => tierOf(r) === 'superadmin_by_flag');
  const idle = rows.filter((r) => tierOf(r) === 'superadmin' && !isSuperadminHolder(r));
  const unscoped = rows.filter((r) => tierOf(r) === 'unscoped');
  const admins = rows.some((r) => tierOf(r) !== null);
  return { ok: holders.length > 0 || !admins, holders, byFlagOnly, idle, unscoped };
}
