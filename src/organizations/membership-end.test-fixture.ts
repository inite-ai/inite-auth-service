/**
 * For unit tests of the writes that end a membership: an in-memory
 * `api_keys` table with the three calls the revoke and the introspection
 * make, filtered the way Postgres would.
 */
export interface KeyRow {
  id: string;
  keyHash?: string;
  userId: string | null;
  organizationId: string;
  revoked: boolean;
  revokedAt: Date | null;
  [more: string]: unknown;
}

type KeyWhere = {
  id?: string | { in: string[] };
  keyHash?: string;
  userId?: string;
  organizationId?: string;
  revoked?: boolean;
};

const hit = (k: KeyRow, w: KeyWhere): boolean =>
  (w.id === undefined || (typeof w.id === 'string' ? k.id === w.id : w.id.in.includes(k.id))) &&
  (w.keyHash === undefined || k.keyHash === w.keyHash) &&
  (w.userId === undefined || k.userId === w.userId) &&
  (w.organizationId === undefined || k.organizationId === w.organizationId) &&
  (w.revoked === undefined || k.revoked === w.revoked);

export const keyOf = (
  id: string,
  owner: { userId: string | null; organizationId: string },
  more: Partial<KeyRow> = {},
): KeyRow => ({ id, ...owner, revoked: false, revokedAt: null, ...more });

export function apiKeyTable(keys: KeyRow[] = []) {
  return {
    rows: keys,
    findMany: jest.fn(async ({ where }: { where: KeyWhere }) => keys.filter((k) => hit(k, where))),
    findUnique: jest.fn(
      async ({ where }: { where: KeyWhere }) => keys.find((k) => hit(k, where)) ?? null,
    ),
    updateMany: jest.fn(async ({ where, data }: { where: KeyWhere; data: Partial<KeyRow> }) => {
      const rows = keys.filter((k) => hit(k, where));
      rows.forEach((k) => Object.assign(k, data));
      return { count: rows.length };
    }),
    update: jest.fn(async () => ({})),
  };
}

/** The ids of the keys that still stand. */
export const standing = (keys: KeyRow[]): string[] =>
  keys.filter((k) => !k.revoked).map((k) => k.id);
