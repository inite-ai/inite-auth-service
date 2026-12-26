import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * A query that names a row by a key whose value is `undefined` is refused.
 *
 * Prisma drops an `undefined` value from a filter, so
 * `deleteMany({ where: { userId: undefined, clientId } })` is
 * `deleteMany({ where: { clientId } })`: every person's rows for that
 * client. The services type their ids as required, and a cast or an untyped
 * request field still gets an absent one through. This is the backstop under
 * all of them: the query throws before it reaches the database.
 *
 * Checked: the `where` of the operations that find, change or remove rows
 * by a key. Lists (`findMany`, `count`) keep taking optional filters. Inside
 * `where` the check follows `AND`/`OR`/`NOT`, relation filters and compound
 * keys, and looks at identifying keys only: `status: undefined` on a lookup
 * is an optional filter, `userId: undefined` never is.
 */
const GUARDED_OPERATIONS = new Set([
  'findFirst',
  'findFirstOrThrow',
  'findUnique',
  'findUniqueOrThrow',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
]);

/**
 * Columns that name a row and do not end in `Id`: every `@unique`, and every
 * member of a `@@unique`, in prisma/schema.prisma. The spec reads the schema
 * and fails when one is missing here.
 */
const IDENTIFYING_NAMES = new Set([
  'addressHash',
  'address',
  'code',
  'deviceCodeHash',
  'did',
  'email',
  'fingerprint',
  'jti',
  'key',
  'keyHash',
  'pendingEmailTokenHash',
  'provider',
  'providerSubject',
  'resourceUri',
  'slug',
  'sourceUrl',
  'token',
  'tokenHash',
  'tokenLookup',
  'userCode',
]);

/** `id`, any `…Id` (foreign keys, tenant keys, compound keys such as `userId_clientId`), and the unique columns. */
export function isIdentifyingKey(key: string): boolean {
  return key === 'id' || /Id(_|$)/.test(key) || IDENTIFYING_NAMES.has(key);
}

export class UndefinedFilterError extends Error {
  constructor(
    readonly model: string,
    readonly operation: string,
    readonly path: string,
  ) {
    // The path only: never a value of the query.
    super(`Refused ${model}.${operation}: ${path} is undefined`);
    this.name = 'UndefinedFilterError';
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

/** The path of the first identifying key with an `undefined` value, or null. */
function findUndefined(value: unknown, path: string, identifying: boolean): string | null {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      if (item === undefined && identifying) return `${path}[${i}]`;
      const found = findUndefined(item, `${path}[${i}]`, identifying);
      if (found) return found;
    }
    return null;
  }
  if (!isPlainObject(value)) return null;
  for (const [key, inner] of Object.entries(value)) {
    // Under an identifying key everything is part of naming the row:
    // `{ userId: { in: undefined } }`, `{ userId_clientId: { userId: undefined } }`.
    const names = identifying || isIdentifyingKey(key);
    if (inner === undefined && names) return `${path}.${key}`;
    const found = findUndefined(inner, `${path}.${key}`, names);
    if (found) return found;
  }
  return null;
}

/** Throws {@link UndefinedFilterError} when the query would run with a dropped identifying filter. */
export function assertNoUndefinedIdentifier(model: string, operation: string, args: unknown): void {
  if (!GUARDED_OPERATIONS.has(operation) || !isPlainObject(args)) return;
  if (!Object.prototype.hasOwnProperty.call(args, 'where')) return;
  const path = findUndefined(args.where, 'where', false);
  if (path) throw new UndefinedFilterError(model, operation, path);
}

const logger = new Logger('UndefinedFilterGuard');

/** The Prisma client extension PrismaService installs (prisma.service.ts). */
export const undefinedFilterGuard = Prisma.defineExtension({
  name: 'undefined-filter-guard',
  query: {
    $allModels: {
      // async: a refusal is a rejected query, like any other failed one.
      async $allOperations({ model, operation, args, query }) {
        try {
          assertNoUndefinedIdentifier(model, operation, args);
        } catch (err) {
          // One line a log rule can alert on; the caller gets a 500.
          logger.error(
            `query.undefined_filter ${JSON.stringify({ model, op: operation, path: (err as UndefinedFilterError).path })}`,
          );
          throw err;
        }
        return await query(args);
      },
    },
  },
});
