import { closeDb, db } from './support/db';
import { claims } from './support/http';
import { login, registerPublicClient, signedInPerson, unique } from './support/flows';
import { Visitor } from './support/http';

afterAll(closeDb);

const SESSION_REVOKED = 'https://schemas.openid.net/secevent/caep/event-type/session-revoked';

async function operator(): Promise<string> {
  const person = await signedInPerson(new Visitor());
  await db().user.update({
    where: { id: person.userId },
    data: { metadata: { roles: ['superadmin'] } },
  });
  return login(new Visitor(), person);
}

/** A person who signed in to the client and connected an agent of it. */
async function userOf(clientId: string) {
  const person = await signedInPerson(new Visitor());
  const token = await db().refreshToken.create({
    data: {
      tokenHash: `e2e-${unique()}`,
      userId: person.userId,
      clientId,
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  const agent = await db().agent.create({
    data: { userId: person.userId, clientId },
  });
  const row = await db().user.findUniqueOrThrow({ where: { id: person.userId } });
  return { userId: person.userId, did: row.did!, tokenId: token.id, agentId: agent.id };
}

const suspend = (bearer: string, clientId: string) =>
  new Visitor().post('/v1/admin/oauth-clients/suspend', {
    bearer,
    json: { clientId, reason: 'e2e: reported' },
  });

/**
 * One operator action stops a client for everyone: its agents as well as its
 * refresh tokens, and the relying parties are told who was cut off.
 */
describe('suspending a client ends its agents and signals each person', () => {
  let admin: string;
  let streamId: string;
  beforeAll(async () => {
    admin = await operator();
    // A relying party that polls for session-revoked, as a receiver registers it.
    const stream = await db().ssfStream.create({
      data: {
        streamId: `e2e-${unique()}`,
        deliveryMethod: 'poll',
        eventsRequested: [SESSION_REVOKED],
        aud: ['https://rp.e2e.test'],
      },
    });
    streamId = stream.id;
  });
  afterAll(async () => {
    await db().ssfStream.deleteMany({ where: { id: streamId } });
  });

  it('agents and tokens of the client are revoked; another client of the same person is not touched', async () => {
    const clientId = await registerPublicClient(new Visitor());
    const other = await registerPublicClient(new Visitor());
    const first = await userOf(clientId);
    const second = await userOf(clientId);
    const elsewhere = await db().agent.create({
      data: { userId: first.userId, clientId: other },
    });

    const reply = await suspend(admin, clientId);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      clientId,
      refreshTokensRevoked: 2,
      agentsRevoked: 2,
      subjectsAffected: 2,
    });

    for (const person of [first, second]) {
      expect(await db().agent.findUnique({ where: { id: person.agentId } })).toMatchObject({
        revokedAt: expect.any(Date),
      });
      expect(await db().refreshToken.findUnique({ where: { id: person.tokenId } })).toMatchObject({
        revoked: true,
      });
    }
    expect(await db().agent.findUnique({ where: { id: elsewhere.id } })).toMatchObject({
      revokedAt: null,
    });

    // One signal per person, queued for the receiver before the operator was answered.
    const queued = await db().setDelivery.findMany({
      where: { streamId, sub: { in: [first.did, second.did] } },
    });
    expect(queued.map((d) => [d.sub, d.eventType]).sort()).toEqual(
      [first.did, second.did].map((did) => [did, SESSION_REVOKED]).sort(),
    );
    const events = claims(queued[0]!.setJwt).events as Record<string, Record<string, unknown>>;
    expect(events[SESSION_REVOKED]).toMatchObject({ reason: 'client_suspended', client_id: clientId });

    const [event] = await db().securityEvent.findMany({ where: { targetId: clientId, targetType: 'client' } });
    expect(event).toMatchObject({
      event: 'client.suspended',
      clientId,
      actorKind: 'operator',
      outcome: 'success',
    });
    expect(event!.details).toMatchObject({ agentsRevoked: 2, subjectsAffected: 2, refreshTokensRevoked: 2 });
  });

  it('a suspension whose event cannot be stored suspends nothing and signals nobody', async () => {
    const clientId = await registerPublicClient(new Visitor());
    const person = await userOf(clientId);
    const name = `refuse_${unique()}`;
    await db().$executeRawUnsafe(`
      CREATE FUNCTION ${name}() RETURNS trigger AS $$
      BEGIN
        IF NEW."targetId" = '${clientId.replace(/'/g, "''")}' THEN
          RAISE EXCEPTION 'security_events refuses this row (e2e)';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await db().$executeRawUnsafe(
      `CREATE TRIGGER ${name} BEFORE INSERT ON "security_events" FOR EACH ROW EXECUTE FUNCTION ${name}()`,
    );
    try {
      expect((await suspend(admin, clientId)).status).toBe(503);
    } finally {
      await db().$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "security_events"`);
      await db().$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${name}()`);
    }
    expect(await db().oAuthClient.findUnique({ where: { clientId } })).toMatchObject({ suspendedAt: null });
    expect(await db().agent.findUnique({ where: { id: person.agentId } })).toMatchObject({ revokedAt: null });
    expect(await db().refreshToken.findUnique({ where: { id: person.tokenId } })).toMatchObject({
      revoked: false,
    });
    expect(await db().setDelivery.count({ where: { streamId, sub: person.did } })).toBe(0);

    // Once the table takes rows again the same action goes through.
    expect((await suspend(admin, clientId)).status).toBe(200);
    expect(await db().setDelivery.count({ where: { streamId, sub: person.did } })).toBe(1);
  });
});
