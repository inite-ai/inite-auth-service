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
const migration = (name: string): string =>
  readFileSync(resolve(ROOT, 'prisma/migrations', name, 'migration.sql'), 'utf8');
/** Both run the same statement: 0046 a release ahead, 0047 with the build that stops reading the flag. */
const BACKFILLS = [migration('0046_superadmin_role_backfill'), migration('0047_superadmin_role_only')];
const BACKFILL = BACKFILLS[1] as string;

/** How a superadmin was read before this release: the role, or the flag (admin-scope.ts as it was). */
function wasSuperadmin(metadata: Record<string, unknown>): boolean {
  return metadata.isSuperadmin === true || hasSuperadminRole(metadata);
}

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
 * This release reads a superadmin from the `superadmin` role alone. Before
 * it, `isSuperadmin: true` made one as well. Migrations 0046 and 0047 give
 * the role to every account that had only the flag, so the release must
 * take the console from nobody: every account that was a superadmin by the
 * old reading is one by the new reading once the migration has run, and
 * nobody else becomes one.
 */
describe('migrations 0046 and 0047: the superadmin role for accounts that have only the flag', () => {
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

  it.each([
    ['0046', BACKFILLS[0] as string],
    ['0047', BACKFILLS[1] as string],
  ])('%s gives the role to those rows only, locks nobody out, and matches nothing on a second run', async (_name, sql) => {
    const before = new Map<string, Awaited<ReturnType<typeof account>>>();
    for (const [label, metadata] of ROWS) before.set(label, await account(metadata));

    const touched = await db().$executeRawUnsafe(sql);
    const again = await db().$executeRawUnsafe(sql);

    const expectedToChange = ROWS.filter(([, , roles]) => roles !== undefined).length;
    expect(touched).toBeGreaterThanOrEqual(expectedToChange);
    expect(again).toBe(0);

    for (const [label, , roles] of ROWS) {
      const was = before.get(label);
      if (!was) throw new Error(`no row for ${label}`);
      const now = await db().user.findUniqueOrThrow({ where: { id: was.id } });
      const superadminBefore = wasSuperadmin(object(was.metadata));
      const scopeAfter = resolveAdminScope({ metadata: object(now.metadata) });

      // Nobody loses the console, and nobody is handed it.
      expect([label, scopeAfter?.kind === 'superadmin']).toEqual([label, superadminBefore]);
      if (roles === undefined) {
        expect([label, now.metadata]).toEqual([label, was.metadata]);
      } else {
        expect([label, now.metadata]).toEqual([label, { ...object(was.metadata), roles }]);
      }
    }
  });

  it('the two migrations are the same statement', () => {
    const statement = (sql: string) => sql.slice(sql.indexOf('UPDATE')).replace(/\s*--.*$/gm, '');
    expect(statement(BACKFILLS[1] as string)).toBe(statement(BACKFILLS[0] as string));
  });

  const STATS = '/v1/admin/stats';
  const statsFor = async (bearer: string) => (await new Visitor().get(STATS, { bearer })).status;

  const ME = '/v1/auth/identity/me';

  it('an operator who had only the flag keeps the console across the release', async () => {
    // The row as the previous release left it; what the deploy does next is the migration.
    const operator = await personWith({ isSuperadmin: true, isAdmin: true, roles: ['user', 'admin'] });
    await db().$executeRawUnsafe(BACKFILL);

    // The guard reads the row at every request: the token from before, and a new sign-in.
    expect(await statsFor(operator.accessToken)).toBe(200);
    const fresh = await login(new Visitor(), operator);
    const row = await new Visitor().get(`/v1/admin/users/${operator.userId}`, { bearer: fresh });
    expect(row.status).toBe(200);
    expect(row.body.adminTier).toBe('superadmin');
    expect(row.body.metadata.roles).toEqual(['user', 'admin', 'superadmin']);
  });

  it('the flag set after the migration opens nothing, and the console says why', async () => {
    const marked = await personWith({ isSuperadmin: true, isAdmin: true, roles: ['user', 'admin'] });
    const refused = await new Visitor().get(STATS, { bearer: marked.accessToken });
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toContain('no company and no superadmin role');

    const flagOnly = await personWith({ isSuperadmin: true });
    const plain = await new Visitor().get(STATS, { bearer: flagOnly.accessToken });
    expect(plain.status).toBe(403);
    expect(JSON.stringify(plain.body)).not.toContain('no company');

    // What the account is shown about itself no longer carries the flag.
    const me = await new Visitor().get(ME, { bearer: flagOnly.accessToken });
    expect(me.status).toBe(200);
    expect(me.body.metadata.isSuperadmin).toBeUndefined();

    // A superadmin sees the first one marked in the users list.
    const operator = await personWith({ roles: ['superadmin'] });
    const row = await new Visitor().get(`/v1/admin/users/${marked.userId}`, {
      bearer: operator.accessToken,
    });
    expect(row.body.adminTier).toBe('unscoped');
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
    const flagOnly = await account({ isSuperadmin: true, isAdmin: true });

    const listed = cli('list');
    expect(listed.status).toBe(0);
    expect(listed.text).toMatch(/marked admin with neither the role nor a company \(no access\): [1-9]/);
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

    // What the deploy log gets: counts, no account.
    const quiet = cli('check', '--quiet');
    expect(quiet.status).toBe(0);
    expect(quiet.text).toMatch(/superadmin role, verified and not disabled: [1-9]/);
    expect(quiet.text).not.toContain(target.id);
    expect(quiet.text).not.toContain('@');
  }, 120_000);
});
