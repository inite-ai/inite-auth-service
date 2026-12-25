import { closeDb, db } from './support/db';
import { login, registerPublicClient, signedInPerson } from './support/flows';
import { Visitor } from './support/http';

afterAll(closeDb);

type Row = { event: string; outcome: string; clientId: string | null; details: Record<string, unknown> | null };

/** Rows of one event, waited for: an event taken from an audit call is written after the answer. */
async function rows(where: Record<string, unknown>): Promise<Row[]> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const found = await db().securityEvent.findMany({ where, orderBy: { id: 'asc' } });
    if (found.length > 0) return found as unknown as Row[];
    await new Promise((r) => setTimeout(r, 100));
  }
  return [];
}

/**
 * A change an operator makes is recorded under its own event, which an
 * operator can ask the events list for by name.
 */
describe('changes are recorded under their own events', () => {
  let admin: string;
  beforeAll(async () => {
    const person = await signedInPerson(new Visitor());
    await db().user.update({
      where: { id: person.userId },
      data: { metadata: { roles: ['superadmin'] } },
    });
    admin = await login(new Visitor(), person);
  });

  it('an edit of a client is `client.updated` with the old and the new of what it may do', async () => {
    const clientId = await registerPublicClient(new Visitor());
    const before = await db().oAuthClient.findUniqueOrThrow({ where: { clientId } });
    const allowedScopes = [...before.allowedScopes, 'email'].filter((s, i, all) => all.indexOf(s) === i);
    const edit = await new Visitor().request('PUT', `/v1/admin/oauth-clients/${clientId}`, {
      bearer: admin,
      json: { allowedScopes, active: false },
    });
    expect(edit.status).toBe(200);

    const [event] = await rows({ event: 'client.updated', clientId });
    expect(event).toMatchObject({ outcome: 'success', actorKind: 'operator', targetType: 'client' });
    const details = event!.details as { old: string[]; new: string[]; changedFields: string[] };
    expect(details.changedFields).toEqual(['allowedScopes', 'active']);
    expect(details.old).toContain('active=true');
    expect(details.new).toContain('active=false');
    expect(details.new.some((entry) => entry.startsWith('allowedScopes='))).toBe(
      allowedScopes.length !== before.allowedScopes.length,
    );
    // Nothing of it is left under the generic name.
    expect(await db().securityEvent.count({ where: { event: 'admin.action', clientId } })).toBe(0);

    const listed = await new Visitor().get('/v1/admin/security-events', {
      bearer: admin,
      query: { event: 'client.updated', clientId },
    });
    expect(listed.status).toBe(200);
    expect((listed.body as { rows: Row[] }).rows.map((r) => r.event)).toEqual(['client.updated']);
  });

  it('deleting a client is `client.deleted`', async () => {
    const clientId = await registerPublicClient(new Visitor());
    const gone = await new Visitor().request('DELETE', `/v1/admin/oauth-clients/${clientId}`, {
      bearer: admin,
    });
    expect(gone.status).toBeLessThan(300);
    const [event] = await rows({ event: 'client.deleted', clientId });
    expect(event).toMatchObject({ outcome: 'success', actorKind: 'operator' });
  });
});
