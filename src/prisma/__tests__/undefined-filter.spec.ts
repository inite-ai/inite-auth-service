import * as fs from 'fs';
import * as path from 'path';
import {
  assertNoUndefinedIdentifier,
  isIdentifyingKey,
  UndefinedFilterError,
} from '../undefined-filter.guard';

/**
 * Prisma drops an `undefined` value from a filter: a revoke "for this person
 * and this client" with no person is a revoke for everyone at that client.
 * The backstop refuses the query whatever the caller's types said.
 */
describe('a query with an undefined identifying filter is refused', () => {
  const run = (operation: string, args: unknown) => () =>
    assertNoUndefinedIdentifier('RefreshToken', operation, args);

  it('refuses the revoke-for-everyone shape', () => {
    const args = { where: { userId: undefined, clientId: 'inite-shop' }, data: { revoked: true } };
    expect(run('updateMany', args)).toThrow(UndefinedFilterError);
    expect(run('updateMany', args)).toThrow('Refused RefreshToken.updateMany: where.userId is undefined');
    expect(run('deleteMany', { where: { userId: undefined } })).toThrow(UndefinedFilterError);
  });

  it.each([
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
  ])('%s is checked', (operation) => {
    expect(run(operation, { where: { id: undefined } })).toThrow(UndefinedFilterError);
    expect(run(operation, { where: { id: 'r1' } })).not.toThrow();
  });

  it('finds it in a compound key, a logical group, a relation and a filter object', () => {
    for (const where of [
      { userId_clientId: { userId: 'u1', clientId: undefined } },
      { AND: [{ clientId: 'c1' }, { userId: undefined }] },
      { OR: [{ id: 'r1' }, { NOT: { tokenLookup: undefined } }] },
      { user: { did: undefined } },
      { user: { is: { email: undefined } } },
      { userId: { in: undefined } },
      { userId: { not: undefined } },
      { id: { in: ['r1', undefined] } },
      { clientId: 'c1', companyId: undefined },
    ]) {
      expect({ where, refused: threw(run('findFirst', { where })) }).toEqual({ where, refused: true });
    }
  });

  it('names the path and no value', () => {
    try {
      run('deleteMany', { where: { AND: [{ clientId: 'secret-client' }, { userId: undefined }] } })();
      throw new Error('not refused');
    } catch (err) {
      expect(err).toBeInstanceOf(UndefinedFilterError);
      expect((err as UndefinedFilterError).path).toBe('where.AND[1].userId');
      expect((err as Error).message).not.toContain('secret-client');
    }
  });

  it('lets a complete filter through, with null, dates and optional non-identifying filters', () => {
    for (const where of [
      { userId: 'u1', clientId: 'c1' },
      { userId: 'u1', revoked: undefined },
      { id: 'r1', expiresAt: { gt: new Date() } },
      { userId: 'u1', companyId: null },
      { userId: { in: ['u1', 'u2'] }, status: { not: undefined } },
      { user: { did: 'did:inite:1' }, scope: undefined },
    ]) {
      expect({ where, refused: threw(run('updateMany', { where })) }).toEqual({ where, refused: false });
    }
  });

  it('leaves lists and writes without a filter alone', () => {
    expect(run('findMany', { where: { userId: undefined } })).not.toThrow();
    expect(run('count', { where: { userId: undefined } })).not.toThrow();
    expect(run('create', { data: { userId: undefined } })).not.toThrow();
    expect(run('deleteMany', {})).not.toThrow();
    expect(run('deleteMany', undefined)).not.toThrow();
  });
});

function threw(fn: () => void): boolean {
  try {
    fn();
    return false;
  } catch (err) {
    if (err instanceof UndefinedFilterError) return true;
    throw err;
  }
}

describe('which keys identify a row', () => {
  it('ids, foreign and tenant keys, compound keys', () => {
    for (const key of ['id', 'userId', 'clientId', 'companyId', 'organizationId', 'userId_clientId']) {
      expect({ key, identifying: isIdentifyingKey(key) }).toEqual({ key, identifying: true });
    }
    for (const key of ['status', 'revoked', 'scope', 'expiresAt', 'paid', 'AND', 'user']) {
      expect({ key, identifying: isIdentifyingKey(key) }).toEqual({ key, identifying: false });
    }
  });

  // A new unique column is a new way to name a row: it has to be known here.
  it('every @id, @unique, @@unique and foreign-key column of the schema', () => {
    const schema = fs.readFileSync(path.resolve(__dirname, '../../../prisma/schema.prisma'), 'utf8');
    const columns = new Set<string>();
    for (const line of schema.split('\n')) {
      const field = /^\s+(\w+)\s+\S+.*@(id|unique)\b/.exec(line);
      if (field) columns.add(field[1]!);
      const lists = [
        ...line.matchAll(/@@(?:unique|id)\(\[([^\]]+)\]/g),
        ...line.matchAll(/@relation\([^)]*fields:\s*\[([^\]]+)\]/g),
      ];
      for (const list of lists) {
        for (const name of list[1]!.split(',')) columns.add(name.trim().split('(')[0]!);
      }
    }
    expect(columns.size).toBeGreaterThan(20);
    expect([...columns].filter((c) => !isIdentifyingKey(c)).sort()).toEqual([]);
  });
});
