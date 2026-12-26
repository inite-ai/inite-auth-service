import { Prisma, PrismaClient } from '@prisma/client';

/**
 * An e-mail address names one mailbox whatever case it is typed in, so it
 * names one account here. This module is the one place that says what "the
 * same address" means: every door that finds an account by its address asks
 * `findUserByEmail`, every check that an address is free asks `emailTaken`,
 * and every write of an address stores `normaliseEmail` of it.
 *
 * A few accounts made before this rule differ from one another only by the
 * case of their address. Nothing here merges them. Each is still found by
 * its own exact spelling, and a spelling that is neither of theirs finds
 * nobody and is free for nobody. scripts/email-twins.ts lists them.
 */

/** The stored and compared form: no surrounding space, lower case. Nothing else is folded. */
export function normaliseEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** What the lookups need of a client: the application's, or a transaction's. */
export type EmailDb = Pick<PrismaClient, '$queryRaw' | 'user'>;

export interface EmailMatch {
  id: string;
  email: string;
}

type UserShape = Omit<Prisma.UserFindUniqueArgs, 'where'>;

/**
 * The accounts whose address is this one in any case, the exact spelling
 * first, then the lower-case one. Compared with `lower()` and `=`, never
 * with a pattern: `_` and `%` in an address are those characters only. The
 * two plain comparisons beside it keep an exact spelling found where the
 * database folds case by other rules than `toLowerCase()` does.
 *
 * A handful at most: more than one row is already the exception.
 */
export async function emailMatches(db: EmailDb, raw: string): Promise<EmailMatch[]> {
  const typed = raw.trim();
  const address = normaliseEmail(raw);
  if (!address) return [];
  return await db.$queryRaw<EmailMatch[]>`
    SELECT "id", "email" FROM "users"
    WHERE lower("email") = ${address} OR "email" = ${typed} OR "email" = ${address}
    ORDER BY ("email" = ${typed}) DESC, ("email" = ${address}) DESC, "createdAt" ASC
    LIMIT 5`;
}

/**
 * Which of the matches a sign-in with this spelling means: the account
 * stored with exactly it, else the one stored in lower case, else the only
 * one there is. Several that differ from what was typed are nobody's.
 */
export function chooseMatch(matches: EmailMatch[], raw: string): EmailMatch | null {
  const typed = raw.trim();
  const address = normaliseEmail(raw);
  return (
    matches.find((m) => m.email === typed) ??
    matches.find((m) => m.email === address) ??
    (matches.length === 1 ? (matches[0] ?? null) : null)
  );
}

/**
 * The account an address signs in to, in whatever case it was typed.
 * `shape` is the `select` or `include` of a `findUnique`.
 *
 * The exact spelling is asked for first, on the unique index: the usual
 * sign-in costs what it did.
 */
export async function findUserByEmail<A extends UserShape = Record<never, never>>(
  db: EmailDb,
  raw: string,
  shape?: A,
): Promise<Prisma.UserGetPayload<A> | null> {
  type Found = Prisma.UserGetPayload<A> | null;
  const typed = raw.trim();
  if (!typed) return null;
  const exact = await db.user.findUnique({ where: { email: typed }, ...shape });
  if (exact) return exact as Found;
  const match = chooseMatch(await emailMatches(db, raw), raw);
  if (!match) return null;
  return (await db.user.findUnique({ where: { id: match.id }, ...shape })) as Found;
}

/**
 * Whether no new account, and no change of address, may take this address:
 * some account has it in some case. `exceptUserId` is the account asking,
 * where its own address is not in its way.
 */
export async function emailTaken(
  db: EmailDb,
  raw: string,
  exceptUserId?: string,
): Promise<boolean> {
  const matches = await emailMatches(db, raw);
  return matches.some((m) => m.id !== exceptUserId);
}

/**
 * The error a write gets from the unique index on `users.email`, for an
 * address that differs from a stored one by case only: the index compares
 * bytes and would let it in. Every door already answers this error as it
 * answers an address somebody took a moment earlier.
 */
export function addressTakenError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    'Unique constraint failed on the fields: (`email`)',
    { code: 'P2002', clientVersion: Prisma.prismaVersion.client, meta: { target: ['email'] } },
  );
}

/**
 * The form to store as this account's address, or the unique index's own
 * error when another account has the address in any case. The address the
 * account already has is given back as it is stored.
 */
export async function emailToStore(
  db: EmailDb,
  raw: string,
  account: { id: string; email: string | null },
): Promise<string> {
  if (raw === account.email) return raw;
  if (await emailTaken(db, raw, account.id)) throw addressTakenError();
  return normaliseEmail(raw);
}
