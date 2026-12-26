import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emailMatches, emailTaken, findUserByEmail } from '../../src/common/email-identity';
import { readEmailTwins } from '../../src/account/email-twins';
import { closeDb, db } from './support/db';
import { login, signedInPerson, unique } from './support/flows';
import { Visitor } from './support/http';

afterAll(closeDb);

const MIGRATION = readFileSync(
  resolve(__dirname, '../../prisma/migrations/0051_email_lower_index/migration.sql'),
  'utf8',
);
/** The migration's statements: a prepared statement carries one command. */
const STATEMENTS = MIGRATION.split('\n')
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean);
const INDEX = STATEMENTS[0] ?? '';

/** A row written as a release before this rule wrote it: the address exactly as given. */
async function stored(email: string, over: { emailVerified?: boolean } = {}) {
  return db().user.create({
    data: {
      did: `did:key:z${randomBytes(16).toString('hex')}`,
      email,
      emailVerified: over.emailVerified ?? true,
    },
  });
}
const emailOf = async (id: string) => (await db().user.findUniqueOrThrow({ where: { id } })).email;

/**
 * Migration 0051 adds the index a look-up in any case reads. It rewrites no
 * address: that is migration 0053, one release later.
 */
describe('migration 0051: the index on the lower-cased address', () => {
  it('is one statement, the index, and running it again changes nothing', async () => {
    expect(STATEMENTS).toHaveLength(1);
    expect(INDEX).toContain('IF NOT EXISTS');
    expect(MIGRATION).not.toMatch(/^\s*UPDATE/m);

    const d = `${unique()}.mig.e2e.test`;
    const capital = await stored(`Some.One@${d}`);
    await db().$executeRawUnsafe(INDEX);
    expect(await emailOf(capital.id)).toBe(`Some.One@${d}`);
  });

  it('left the index a look-up in any case reads, and no unique one on the lower-cased address', async () => {
    const indexes = await db().$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'users' AND indexdef ILIKE '%lower(%'`;
    expect(indexes.map((i) => i.indexname)).toEqual(['users_email_lower_idx']);
    expect(indexes[0]?.indexdef).not.toMatch(/UNIQUE/i);
  });
});

/**
 * Migration 0053 lower-cases the addresses stored with capitals, except
 * where two accounts differ by case only: those rows are not touched.
 */
describe('migration 0053: addresses stored with capitals', () => {
  const LOWER_CASE = readFileSync(
    resolve(__dirname, '../../prisma/migrations/0053_email_lower_case/migration.sql'),
    'utf8',
  )
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  it('is one statement, an update of users', () => {
    expect(LOWER_CASE).toHaveLength(1);
    expect(LOWER_CASE[0]).toMatch(/^UPDATE "users"/);
  });

  it('lower-cases an address nobody else has, leaves twins and everything else alone, and matches nothing on a second run', async () => {
    const d = `${unique()}.low.e2e.test`;
    const capital = await stored(`Some.One@${d.toUpperCase()}`);
    const lower = await stored(`plain@${d}`);
    const twinA = await stored(`Pair@${d}`);
    const twinB = await stored(`PAIR@${d}`);
    const twinLower = await stored(`both@${d}`);
    const twinUpper = await stored(`Both@${d}`);
    const wildcard = await stored(`A_B%@${d}`);
    const notATwin = await stored(`aXbc@${d}`);
    const noAddress = await db().user.create({
      data: { did: `did:key:z${randomBytes(16).toString('hex')}` },
    });

    const touched = await db().$executeRawUnsafe(LOWER_CASE[0] ?? '');
    const again = await db().$executeRawUnsafe(LOWER_CASE[0] ?? '');

    expect(touched).toBeGreaterThanOrEqual(3);
    expect(again).toBe(0);
    expect(await emailOf(capital.id)).toBe(`some.one@${d}`);
    expect(await emailOf(lower.id)).toBe(`plain@${d}`);
    expect(await emailOf(twinA.id)).toBe(`Pair@${d}`);
    expect(await emailOf(twinB.id)).toBe(`PAIR@${d}`);
    expect(await emailOf(twinLower.id)).toBe(`both@${d}`);
    expect(await emailOf(twinUpper.id)).toBe(`Both@${d}`);
    expect(await emailOf(wildcard.id)).toBe(`a_b%@${d}`);
    expect(await emailOf(notATwin.id)).toBe(`axbc@${d}`);
    expect(await emailOf(noAddress.id)).toBeNull();
  });
});

/** The look-up every door uses, against the database it runs on. */
describe('finding an account by its address, in Postgres', () => {
  it('finds it in any case, by the exact spelling first where two accounts differ by case only', async () => {
    const d = `${unique()}.find.e2e.test`;
    const one = await stored(`Person@${d}`);
    const twinA = await stored(`Pair@${d}`);
    const twinB = await stored(`PAIR@${d}`);

    for (const typed of [
      `Person@${d}`,
      `person@${d}`,
      `PERSON@${d.toUpperCase()}`,
      `  person@${d} `,
    ]) {
      await expect(findUserByEmail(db(), typed, { select: { id: true } })).resolves.toEqual({
        id: one.id,
      });
    }
    await expect(findUserByEmail(db(), `Pair@${d}`, { select: { id: true } })).resolves.toEqual({
      id: twinA.id,
    });
    await expect(findUserByEmail(db(), `PAIR@${d}`, { select: { id: true } })).resolves.toEqual({
      id: twinB.id,
    });
    await expect(findUserByEmail(db(), `pair@${d}`)).resolves.toBeNull();
    await expect(emailTaken(db(), `pair@${d}`)).resolves.toBe(true);
    await expect(emailTaken(db(), `person@${d}`, one.id)).resolves.toBe(false);
    expect((await emailMatches(db(), `PAIR@${d}`)).map((m) => m.id)).toEqual([twinB.id, twinA.id]);
  });

  it('`_` and `%` in an address are those characters: they match no other address', async () => {
    const d = `${unique()}.wild.e2e.test`;
    await stored(`aXb@${d}`);
    await stored(`100abc@${d}`);
    const underscore = await stored(`a_c@${d}`);
    const percent = await stored(`50%@${d}`);

    await expect(findUserByEmail(db(), `a_b@${d}`)).resolves.toBeNull();
    await expect(findUserByEmail(db(), `100%@${d}`)).resolves.toBeNull();
    await expect(emailTaken(db(), `%@${d}`)).resolves.toBe(false);
    await expect(emailTaken(db(), `___@${d}`)).resolves.toBe(false);
    await expect(emailTaken(db(), '%')).resolves.toBe(false);
    await expect(findUserByEmail(db(), `A_C@${d}`, { select: { id: true } })).resolves.toEqual({
      id: underscore.id,
    });
    await expect(
      findUserByEmail(db(), `50%@${d.toUpperCase()}`, { select: { id: true } }),
    ).resolves.toEqual({ id: percent.id });
  });

  it('the operator read lists the accounts that share an address, and only those', async () => {
    const d = `${unique()}.twins.e2e.test`;
    const twinA = await stored(`Pair@${d}`);
    const twinB = await stored(`pair@${d}`, { emailVerified: false });
    await stored(`alone@${d}`);

    const report = await readEmailTwins(db());
    const group = report.groups.find((g) => g.some((a) => a.id === twinA.id));
    expect(
      group?.map((a) => [a.id, a.emailVerified, a.memberships, a.activeRefreshTokens]),
    ).toEqual([
      [twinA.id, true, 0, 0],
      [twinB.id, false, 0, 0],
    ]);
    expect(report.groups.flat().some((a) => a.email === `alone@${d}`)).toBe(false);
    expect(report.storedWithCapitals).toBeGreaterThanOrEqual(1);
  });
});

/** The same rule through the HTTP doors. */
describe('a person signs in with the address in any case', () => {
  it('password sign-in finds the account, and a sign-up with another spelling opens no second one', async () => {
    const person = await signedInPerson(new Visitor());
    const shouted = person.email.toUpperCase();

    const token = await login(new Visitor(), { ...person, email: shouted });
    expect(typeof token).toBe('string');

    const again = await new Visitor().post('/v1/auth/password/register', {
      json: {
        email: shouted,
        password: `E2e-${randomBytes(18).toString('base64url')}`,
        name: 'Again',
      },
    });
    expect(again.status).toBe(201);
    expect((await emailMatches(db(), person.email)).map((m) => m.id)).toEqual([person.userId]);
  });
});
