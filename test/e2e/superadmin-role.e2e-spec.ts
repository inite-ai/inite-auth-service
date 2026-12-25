import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Prisma } from '@prisma/client';
import { hasSuperadminRole, resolveAdminScope } from '../../src/admin/admin-scope';
import { SUPERADMIN_HOLDER_WHERE } from '../../src/admin/last-superadmin';
import { closeDb, db } from './support/db';
import { E2E_DATABASE_URL } from './support/env';
import { login, signedInPerson, unique } from './support/flows';
import { Visitor } from './support/http';

afterAll(closeDb);

const ROOT = resolve(__dirname, '../..');
const BACKFILL = readFileSync(
  resolve(ROOT, 'prisma/migrations/0046_superadmin_role_backfill/migration.sql'),
  'utf8',
);

type Metadata = Record<string, unknown> | unknown[] | null;

const object = (metadata: unknown): Record<string, unknown> =>
  typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : {};

async function account(metadata: Metadata | undefined, over: Prisma.UserCreateInput | object = {}) {
  const id = unique();
  return db().user.create({
    data: {
      did: `did:key:z${randomBytes(16).toString('hex')}`,
      email: `row-${id}@superadmin.e2e.test`,
      emailVerified: true,
      ...(metadata === undefined
        ? {}
        : { metadata: metadata === null ? Prisma.JsonNull : (metadata as Prisma.InputJsonValue) }),
      ...over,
    },
  });
}

async function personWith(metadata: Prisma.InputJsonObject) {
  const person = await signedInPerson(new Visitor());
  await db().user.update({ where: { id: person.userId }, data: { metadata } });
  return { ...person, accessToken: await login(new Visitor(), person) };
}

/**
 * Migration 0046 gives the superadmin role to every account that is a
 * superadmin by the `isSuperadmin` flag alone. It must change nobody's
 * access: the same accounts are superadmins before and after, by the
 * service's own reading of each row.
 */
describe('migration 0046: the superadmin role for accounts that have only the flag', () => {
  // [what the row is, its metadata, the roles it must have afterwards (undefined: the row is untouched)]
  const ROWS: Array<[string, Metadata | undefined, unknown[] | undefined]> = [
    ['the flag alone', { isSuperadmin: true }, ['superadmin']],
    [
      'the flag beside other roles and keys',
      { isSuperadmin: true, isAdmin: true, roles: ['user', 'admin'], theme: 'dark' },
      ['user', 'admin', 'superadmin'],
    ],
    ['the flag and an empty roles array', { isSuperadmin: true, roles: [] }, ['superadmin']],
    ['the flag and a roles value that is not an array', { isSuperadmin: true, roles: 'admin' }, ['superadmin']],
    ['the flag on a company admin', { isSuperadmin: true, roles: ['admin'], companyId: 'acme' }, ['admin', 'superadmin']],
    ['the flag and the role', { isSuperadmin: true, roles: ['superadmin', 'user'] }, undefined],
    ['the role alone', { roles: ['user', 'superadmin'] }, undefined],
    ['a flag that is false', { isSuperadmin: false, isAdmin: true, roles: ['admin'] }, undefined],
    ['a flag that is the string "true"', { isSuperadmin: 'true', roles: ['admin'] }, undefined],
    ['a flag that is 1', { isSuperadmin: 1 }, undefined],
    ['a company admin', { isAdmin: true, companyId: 'acme' }, undefined],
    ['an admin with no company', { isAdmin: true, roles: ['user', 'admin'] }, undefined],
    [
      'the flag, and the word only inside a nested array',
      { isSuperadmin: true, roles: [['superadmin']] },
      [['superadmin'], 'superadmin'],
    ],
    ['an ordinary account', { roles: ['user'], didPublicKey: 'k' }, undefined],
    ['empty metadata', {}, undefined],
    ['metadata that is a JSON array', ['isSuperadmin', true], undefined],
    ['metadata that is JSON null', null, undefined],
    ['no metadata at all', undefined, undefined],
  ];

  it('gives the role to those rows only, changes no scope, and matches nothing on a second run', async () => {
    const before = new Map<string, Awaited<ReturnType<typeof account>>>();
    for (const [label, metadata] of ROWS) before.set(label, await account(metadata));

    const touched = await db().$executeRawUnsafe(BACKFILL);
    const again = await db().$executeRawUnsafe(BACKFILL);

    const expectedToChange = ROWS.filter(([, , roles]) => roles !== undefined).length;
    expect(touched).toBeGreaterThanOrEqual(expectedToChange);
    expect(again).toBe(0);

    for (const [label, , roles] of ROWS) {
      const was = before.get(label);
      if (!was) throw new Error(`no row for ${label}`);
      const now = await db().user.findUniqueOrThrow({ where: { id: was.id } });
      const scopeBefore = resolveAdminScope({ metadata: object(was.metadata) });
      const scopeAfter = resolveAdminScope({ metadata: object(now.metadata) });

      // Nobody's access changes, in either direction.
      expect([label, scopeAfter]).toEqual([label, scopeBefore]);
      // Every superadmin now holds the role itself.
      if (scopeBefore?.kind === 'superadmin') {
        expect([label, hasSuperadminRole(object(now.metadata))]).toEqual([label, true]);
      }
      if (roles === undefined) {
        expect([label, now.metadata]).toEqual([label, was.metadata]);
      } else {
        expect([label, now.metadata]).toEqual([label, { ...object(was.metadata), roles }]);
      }
    }
  });

  const STATS = '/v1/admin/stats';
  const statsFor = async (bearer: string) => (await new Visitor().get(STATS, { bearer })).status;

  it('an operator who had only the flag keeps the console, and is listed with the role', async () => {
    const operator = await personWith({ isSuperadmin: true, isAdmin: true, roles: ['user', 'admin'] });
    expect(await statsFor(operator.accessToken)).toBe(200);
    const flagged = await new Visitor().get(`/v1/admin/users/${operator.userId}`, {
      bearer: operator.accessToken,
    });
    expect(flagged.body.adminTier).toBe('superadmin_by_flag');

    await db().$executeRawUnsafe(BACKFILL);

    // The guard reads the row at every request: the same token, and a new sign-in.
    expect(await statsFor(operator.accessToken)).toBe(200);
    const fresh = await login(new Visitor(), operator);
    const row = await new Visitor().get(`/v1/admin/users/${operator.userId}`, { bearer: fresh });
    expect(row.status).toBe(200);
    expect(row.body.adminTier).toBe('superadmin');
    expect(row.body.metadata.roles).toEqual(['user', 'admin', 'superadmin']);
  });

  // The one row that gains something, stated so that it is a decision and not a surprise.
  // (platformRoleClaim already answers superadmin for it: platform-role-claim.spec.ts.)
  it('the flag with no admin mark: a platform operator to the products already, now admitted to the console too', async () => {
    const operator = await personWith({ isSuperadmin: true });
    expect(await statsFor(operator.accessToken)).toBe(403);

    await db().$executeRawUnsafe(BACKFILL);

    expect(await statsFor(operator.accessToken)).toBe(200);
  });
});

describe('the last superadmin', () => {
  /**
   * Every other holder in the database is set aside for the length of one
   * test (the suite runs one file at a time), so the operator here is the
   * last one, and put back afterwards.
   */
  async function asTheLastHolder(operatorId: string, run: () => Promise<void>): Promise<void> {
    const others = await db().user.findMany({
      where: { id: { not: operatorId }, ...SUPERADMIN_HOLDER_WHERE },
      select: { id: true },
    });
    const ids = others.map((o) => o.id);
    await db().user.updateMany({ where: { id: { in: ids } }, data: { emailVerified: false } });
    try {
      await run();
    } finally {
      await db().user.updateMany({ where: { id: { in: ids } }, data: { emailVerified: true } });
    }
  }

  it('cannot be demoted, unverified, disabled or deleted through the admin API; with a second holder it can step down', async () => {
    const operator = await personWith({ roles: ['user', 'admin', 'superadmin'], isAdmin: true });
    const bearer = operator.accessToken;
    const self = `/v1/admin/users/${operator.userId}`;

    await asTheLastHolder(operator.userId, async () => {
      const refused = [
        await new Visitor().request('PUT', `${self}/roles`, { bearer, json: { roles: ['user', 'admin'] } }),
        await new Visitor().request('PUT', self, { bearer, json: { metadata: { roles: [] } } }),
        await new Visitor().request('PUT', self, { bearer, json: { emailVerified: false } }),
        await new Visitor().post(`${self}/disable`, { bearer, json: { reason: 'test' } }),
        await new Visitor().request('DELETE', self, { bearer }),
      ];
      for (const reply of refused) {
        expect([reply.status, JSON.stringify(reply.body)]).toEqual([
          409,
          expect.stringContaining('last superadmin'),
        ]);
      }
      const row = await db().user.findUniqueOrThrow({ where: { id: operator.userId } });
      expect(row.metadata).toEqual({ roles: ['user', 'admin', 'superadmin'], isAdmin: true });
      expect([row.emailVerified, row.disabledAt]).toEqual([true, null]);

      // An edit that leaves the role alone goes through.
      const renamed = await new Visitor().request('PUT', self, { bearer, json: { name: 'Still here' } });
      expect(renamed.status).toBe(200);

      // A second holder: an unverified or disabled one does not count, a usable one does.
      const second = await account({ roles: ['superadmin'] }, { emailVerified: false });
      const stepDown = () =>
        new Visitor().request('PUT', `${self}/roles`, { bearer, json: { roles: ['user'] } });
      expect((await stepDown()).status).toBe(409);
      await db().user.update({
        where: { id: second.id },
        data: { emailVerified: true, disabledAt: new Date() },
      });
      expect((await stepDown()).status).toBe(409);
      await db().user.update({ where: { id: second.id }, data: { disabledAt: null } });
      expect((await stepDown()).status).toBe(200);
      expect((await new Visitor().get('/v1/admin/stats', { bearer })).status).toBe(403);
    });
  });
});

/** The CLI operators reach for when the console is out of reach, run as they run it. */
describe('scripts/superadmin.ts', () => {
  function cli(...args: string[]) {
    const out = spawnSync(
      process.execPath,
      ['-r', 'ts-node/register', '-r', 'tsconfig-paths/register', 'scripts/superadmin.ts', ...args],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL, TS_NODE_TRANSPILE_ONLY: '1' },
      },
    );
    return { status: out.status, text: `${out.stdout}\n${out.stderr}` };
  }

  it('lists holders, refuses a grant that does not name one verified account, and writes only the role', async () => {
    const target = await account({ roles: ['user'], theme: 'dark' });
    const email = target.email as string;
    const unverified = await account({ roles: ['user'] }, { emailVerified: false });
    const flagOnly = await account({ isSuperadmin: true });

    const listed = cli('list');
    expect(listed.status).toBe(0);
    expect(listed.text).toMatch(/superadmin by the isSuperadmin flag only, without the role: [1-9]/);
    expect(listed.text).toContain(flagOnly.id);
    expect(listed.text).not.toContain(target.id);

    for (const args of [
      ['--id', target.id, '--email', 'somebody-else@superadmin.e2e.test'],
      ['--id', unverified.id, '--email', unverified.email as string],
      ['--id', target.id],
      ['--email', email],
    ]) {
      const refused = cli('grant', ...args, '--apply');
      expect([args, refused.status]).toEqual([args, 1]);
      expect(refused.text).toContain('refused');
    }

    const dryRun = cli('grant', '--id', target.id, '--email', email);
    expect([dryRun.status, dryRun.text]).toEqual([0, expect.stringContaining('dry run')]);
    expect((await db().user.findUniqueOrThrow({ where: { id: target.id } })).metadata).toEqual({
      roles: ['user'],
      theme: 'dark',
    });

    const applied = cli('grant', '--id', target.id, '--email', email, '--apply');
    expect([applied.status, applied.text]).toEqual([0, expect.stringContaining('granted')]);
    expect((await db().user.findUniqueOrThrow({ where: { id: target.id } })).metadata).toEqual({
      roles: ['user', 'superadmin'],
      theme: 'dark',
    });
    const audited = await db().oAuthAuditLog.findMany({ where: { event: 'user.superadmin_granted' } });
    expect(audited.map((a) => (a.metadata as { userId: string }).userId)).toContain(target.id);

    const twice = cli('grant', '--id', target.id, '--email', email, '--apply');
    expect([twice.status, twice.text]).toEqual([0, expect.stringContaining('already holds')]);

    const check = cli('check');
    expect(check.status).toBe(0);
    expect(check.text).toContain(target.id);
  }, 120_000);
});
