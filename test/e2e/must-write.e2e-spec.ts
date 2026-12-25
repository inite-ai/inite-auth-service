import type { Prisma } from '@prisma/client';
import { closeDb, db } from './support/db';
import { login, registerPublicClient, signedInPerson, unique } from './support/flows';
import { Visitor } from './support/http';

afterAll(closeDb);

type Row = Record<string, unknown> & { details: Record<string, unknown> | null };

const eventsOf = async (where: Prisma.SecurityEventWhereInput): Promise<Row[]> =>
  (await db().securityEvent.findMany({ where, orderBy: { id: 'asc' } })).map((r) => ({
    ...r,
    id: r.id.toString(),
  })) as unknown as Row[];

/** A platform operator: the row says what the admin guards read, and the token is fresh. */
async function operator(): Promise<{ token: string; did: string }> {
  const person = await signedInPerson(new Visitor());
  const row = await db().user.update({
    where: { id: person.userId },
    data: { metadata: { roles: ['superadmin'] } },
  });
  return { token: await login(new Visitor(), person), did: row.did! };
}

/**
 * Make the table refuse one kind of row, as a database that lost the
 * privilege or the disk would, and only for the rows of this test: the
 * trigger names the event and its target, so nothing else in the run is
 * touched. Returns the undo.
 */
async function refuseRows(match: {
  event: string;
  column: 'targetId' | 'subjectUserId';
  value: string;
}): Promise<() => Promise<void>> {
  const name = `refuse_${unique()}`;
  const literal = (text: string): string => `'${text.replace(/'/g, "''")}'`;
  await db().$executeRawUnsafe(`
    CREATE FUNCTION ${name}() RETURNS trigger AS $$
    BEGIN
      IF NEW."event" = ${literal(match.event)} AND NEW."${match.column}" = ${literal(match.value)} THEN
        RAISE EXCEPTION 'security_events refuses this row (e2e)';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await db().$executeRawUnsafe(
    `CREATE TRIGGER ${name} BEFORE INSERT ON "security_events" FOR EACH ROW EXECUTE FUNCTION ${name}()`,
  );
  return async () => {
    await db().$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "security_events"`);
    await db().$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${name}()`);
  };
}

const SETTING = 'MTLS_ISSUER';
const SECRET_SETTING = 'MTLS_TRUSTED_CA_CERT';
const settingRow = (key: string) => db().appSetting.findUnique({ where: { key } });

/**
 * A change an operator makes and the event that records it are one
 * transaction: both are there, or neither is.
 */
describe('a change is written with its security event', () => {
  let admin: { token: string; did: string };
  beforeAll(async () => {
    admin = await operator();
  });
  afterAll(async () => {
    await db().appSetting.deleteMany({ where: { key: { in: [SETTING, SECRET_SETTING] } } });
  });

  it('a setting: the key, the operator, and the value before and after', async () => {
    const first = `https://mtls-${unique()}.e2e.test`;
    const second = `https://mtls-${unique()}.e2e.test`;
    const visitor = new Visitor();
    for (const value of [first, second]) {
      const set = await visitor.request('PUT', `/v1/admin/settings/${SETTING}`, {
        bearer: admin.token,
        json: { value },
      });
      expect(set.status).toBe(200);
    }
    const reset = await visitor.request('DELETE', `/v1/admin/settings/${SETTING}`, {
      bearer: admin.token,
    });
    expect(reset.status).toBe(200);

    const rows = await eventsOf({
      event: 'setting.changed',
      targetId: SETTING,
      actorUserId: admin.did,
    });
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      outcome: 'success',
      actorKind: 'operator',
      targetType: 'setting',
      requestId: expect.any(String),
    });
    expect(rows.map((r) => r.details)).toEqual([
      expect.objectContaining({ key: SETTING, action: 'set', new: first }),
      expect.objectContaining({ key: SETTING, action: 'set', old: first, new: second }),
      expect.objectContaining({ key: SETTING, action: 'reset', old: second, hadOverride: true }),
    ]);
  });

  it('a secret setting: that it changed, and nothing of what it holds', async () => {
    const value = `-----BEGIN CERTIFICATE-----e2e-${unique()}-----END CERTIFICATE-----`;
    const set = await new Visitor().request('PUT', `/v1/admin/settings/${SECRET_SETTING}`, {
      bearer: admin.token,
      json: { value },
    });
    expect(set.status).toBe(200);
    const rows = await eventsOf({
      event: 'setting.changed',
      targetId: SECRET_SETTING,
      actorUserId: admin.did,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.details).toMatchObject({ secret: true, value: 'changed' });
    expect(rows[0]!.details).not.toHaveProperty('old');
    expect(rows[0]!.details).not.toHaveProperty('new');
    expect(JSON.stringify(rows)).not.toContain(value);
  });

  it('a setting whose event cannot be stored is not changed; it is once the table takes rows again', async () => {
    const value = `https://mtls-${unique()}.e2e.test`;
    const put = () =>
      new Visitor().request('PUT', `/v1/admin/settings/${SETTING}`, {
        bearer: admin.token,
        json: { value },
      });
    const before = await settingRow(SETTING);
    const undo = await refuseRows({ event: 'setting.changed', column: 'targetId', value: SETTING });
    try {
      const refused = await put();
      expect(refused.status).toBe(503);
      expect(JSON.stringify(refused.body)).not.toMatch(/security_events refuses|RAISE|prisma/i);
      expect(await settingRow(SETTING)).toEqual(before);
    } finally {
      await undo();
    }
    expect((await put()).status).toBe(200);
    expect(await settingRow(SETTING)).toMatchObject({ value });
  });

  it('an account whose `account.disabled` cannot be stored stays enabled, with its tokens and agents', async () => {
    const person = await signedInPerson(new Visitor());
    const clientId = await registerPublicClient(new Visitor());
    await db().refreshToken.create({
      data: {
        tokenHash: `e2e-${unique()}`,
        userId: person.userId,
        clientId,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const live = () => db().refreshToken.count({ where: { userId: person.userId, revoked: false } });
    const tokens = await live();
    const disable = () =>
      new Visitor().post(`/v1/admin/users/${person.userId}/disable`, {
        bearer: admin.token,
        json: { reason: 'e2e' },
      });

    const undo = await refuseRows({
      event: 'account.disabled',
      column: 'subjectUserId',
      value: person.userId,
    });
    try {
      expect((await disable()).status).toBe(503);
      expect(await db().user.findUnique({ where: { id: person.userId } })).toMatchObject({
        disabledAt: null,
      });
      expect(await live()).toBe(tokens);
      expect(await eventsOf({ event: 'account.disabled', subjectUserId: person.userId })).toEqual([]);
    } finally {
      await undo();
    }

    expect((await disable()).status).toBeLessThan(300);
    expect(
      (await db().user.findUnique({ where: { id: person.userId } }))?.disabledAt,
    ).toBeInstanceOf(Date);
    expect(await live()).toBe(0);
    const [row] = await eventsOf({ event: 'account.disabled', subjectUserId: person.userId });
    expect(row).toMatchObject({ actorKind: 'operator', actorUserId: admin.did });
  });

  it('a change of platform roles names the old and the new, and who made it', async () => {
    const person = await signedInPerson(new Visitor());
    const put = await new Visitor().request('PUT', `/v1/admin/users/${person.userId}/roles`, {
      bearer: admin.token,
      json: { roles: ['user', 'admin'] },
    });
    expect(put.status).toBe(200);
    const rows = await eventsOf({ subjectUserId: person.userId, actorUserId: admin.did });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: 'privilege.platform_role_changed', actorKind: 'operator' });
    expect(rows[0]!.details).toMatchObject({ new: ['user', 'admin'] });
  });
});
