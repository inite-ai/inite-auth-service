/**
 * `$queryRaw` for a hand-written Prisma stub: the look-up of
 * email-identity.ts, answered from the rows a test holds, by the rule the
 * SQL states (same address in any case, the exact spelling first, then the
 * lower-case one, then the oldest). A test with no rows to offer gets "no
 * account has this address in any case". Any other raw query is refused, so
 * a stub never answers a question it was not written for.
 */
export interface StoredAddress {
  id: string;
  email: string | null;
  createdAt?: Date;
}

export function emailLookup(rows: () => readonly StoredAddress[] = () => []): jest.Mock {
  return jest.fn(async (sql: TemplateStringsArray, ...values: unknown[]) => {
    if (!sql.join('?').includes('lower("email") = ?')) {
      throw new Error('emailLookup answers the e-mail look-up only');
    }
    const [address, typed] = values as [string, string];
    const rank = (email: string): number => (email === typed ? 0 : email === address ? 1 : 2);
    const at = (row: StoredAddress): number => row.createdAt?.getTime() ?? 0;
    return rows()
      .filter((row): row is StoredAddress & { email: string } => row.email !== null)
      .filter((row) => row.email.toLowerCase() === address || row.email === typed)
      .sort((a, b) => rank(a.email) - rank(b.email) || at(a) - at(b))
      .slice(0, 5)
      .map((row) => ({ id: row.id, email: row.email }));
  });
}

export interface StoredUser extends StoredAddress {
  did: string;
  emailVerified: boolean;
  name: string | null;
  metadata: unknown;
  passwordHash: string | null;
  disabledAt: Date | null;
  disabledReason: string | null;
  lockoutUntil: Date | null;
  failedLoginCount: number;
  createdAt: Date;
  updatedAt: Date;
  [column: string]: unknown;
}

type Where = { id?: string; email?: string };

/**
 * A `users` table in memory for the doors that find an account by its
 * address: `findUnique` by id or by the exact address (as the unique index
 * answers), the look-up in any case, and writes that refuse a second row
 * with byte-equal address the way the index does (P2002).
 */
export function usersTable(seed: Array<Partial<StoredUser>> = []) {
  const rows: StoredUser[] = [];
  const add = (data: Partial<StoredUser>): StoredUser => {
    if (data.email && rows.some((r) => r.email === data.email)) {
      throw Object.assign(new Error('Unique constraint failed on the fields: (`email`)'), {
        code: 'P2002',
      });
    }
    const n = rows.length + 1;
    const row: StoredUser = {
      id: `u${n}`,
      did: `did:key:u${n}`,
      email: null,
      emailVerified: true,
      name: null,
      metadata: null,
      passwordHash: null,
      disabledAt: null,
      disabledReason: null,
      lockoutUntil: null,
      failedLoginCount: 0,
      createdAt: new Date(1000 * n),
      updatedAt: new Date(1000 * n),
      ...data,
    };
    rows.push(row);
    return row;
  };
  seed.forEach(add);
  const find = (where: Where): StoredUser | null =>
    rows.find((r) =>
      where.id !== undefined
        ? r.id === where.id
        : where.email !== undefined && r.email === where.email,
    ) ?? null;
  const user = {
    findUnique: jest.fn(async ({ where }: { where: Where }) => find(where)),
    create: jest.fn(async ({ data }: { data: Partial<StoredUser> }) => add(data)),
    update: jest.fn(async ({ where, data }: { where: Where; data: Partial<StoredUser> }) => {
      const row = find(where);
      if (!row) throw new Error('no such row');
      return Object.assign(row, data);
    }),
  };
  return { rows, user, prisma: { $queryRaw: emailLookup(() => rows), user } };
}
