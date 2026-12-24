import { parseActor, parseInviteInput, parseTransferInput } from '../app-orgs.input';
import { ADA, BOB, EDU, join, refusal, world, type User } from './app-orgs.fixture';

/** The education client writing on this person's behalf. */
const as = (actor: string) => ({ ...EDU, actor });

/**
 * Rule 10 of app-orgs.ts (app-orgs-actor.ts): a write on a person's behalf
 * names them, and auth decides whether they may make it, the same way for
 * every product.
 */

const CAT: User = {
  id: 'u-cat',
  did: 'did:key:cat',
  email: 'cat@example.org',
  emailVerified: true,
};
const DAN: User = {
  id: 'u-dan',
  did: 'did:key:dan',
  email: 'dan@example.org',
  emailVerified: true,
};

/** edu-rto: Ada owner, Bob admin, Cat teacher; Dan has an account, no membership. */
async function centre() {
  const w = world({ users: [ADA, BOB, CAT, DAN] });
  const { svc } = w;
  await svc.orgs.upsert(EDU, 'edu-rto', { name: 'RTO', tenantId: 'rto-1', active: true });
  await svc.members.putRole(EDU, 'edu-rto', {
    role: 'teacher',
    name: 'Teacher',
    permissions: ['edu:teach'],
  });
  await svc.members.putRole(EDU, 'edu-rto', {
    role: 'lead',
    name: 'Lead',
    permissions: ['org:members:manage', 'edu:teach'],
  });
  await svc.members.putRole(EDU, 'edu-rto', {
    role: 'bookkeeper',
    name: 'Bookkeeper',
    permissions: ['org:billing'],
  });
  await svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'owner' });
  await join(svc, 'edu-rto', { sub: BOB.did, role: 'admin' });
  await join(svc, 'edu-rto', { sub: CAT.did, role: 'teacher' });
  w.audit.record.mockClear();
  return w;
}

/** What was audited, in order. */
const audited = (w: Awaited<ReturnType<typeof centre>>) =>
  w.audit.record.mock.calls.map((c) => c[0] as unknown as Record<string, unknown>);

const roleOf = (w: Awaited<ReturnType<typeof centre>>, u: User) =>
  w.members.find((m) => m.userId === u.id)?.role ?? null;

describe('app orgs rule 10: members, on a person’s behalf', () => {
  it('an admin adds and changes people in roles that do not manage the org', async () => {
    const w = await centre();
    await w.svc.members.put(as(BOB.did), 'edu-rto', { sub: DAN.did, role: 'teacher' });
    await w.svc.members.put(as(BOB.did), 'edu-rto', { sub: DAN.did, role: 'member' });
    await w.svc.members.remove(as(BOB.did), 'edu-rto', DAN.did);
    expect(roleOf(w, DAN)).toBeNull();
    expect(audited(w).map((e) => e.metadata)).toEqual([
      expect.objectContaining({ actor: BOB.did }),
      expect.objectContaining({ actor: BOB.did }),
      expect.objectContaining({ actor: BOB.did }),
    ]);
  });

  it('only an owner gives, changes or takes away a role that manages the org', async () => {
    const w = await centre();
    const put = (sub: string, role: string, actor: string) =>
      refusal(w.svc.members.put(as(actor), 'edu-rto', { sub, role }));
    expect(await put(DAN.did, 'admin', BOB.did)).toEqual([403, 'owner_only']);
    expect(await put(DAN.did, 'lead', BOB.did)).toEqual([403, 'owner_only']);
    expect(await put(ADA.did, 'member', BOB.did)).toEqual([403, 'owner_only']);
    expect(await refusal(w.svc.members.remove(as(BOB.did), 'edu-rto', ADA.did))).toEqual([
      403,
      'owner_only',
    ]);
    expect(roleOf(w, DAN)).toBeNull();
    expect(roleOf(w, ADA)).toBe('owner');
    // The owner may.
    await w.svc.members.put(as(ADA.did), 'edu-rto', { sub: DAN.did, role: 'admin' });
    await w.svc.members.put(as(ADA.did), 'edu-rto', { sub: BOB.did, role: 'teacher' });
    expect([roleOf(w, DAN), roleOf(w, BOB)]).toEqual(['admin', 'teacher']);
    // Dan was added, not asked: his membership waits for him (rule 11).
    expect(w.members.find((m) => m.userId === DAN.id)?.status).toBe('pending');
  });

  it('nobody grants an org permission they do not hold', async () => {
    const w = await centre();
    expect(
      await refusal(
        w.svc.members.put(as(BOB.did), 'edu-rto', { sub: DAN.did, role: 'bookkeeper' }),
      ),
    ).toEqual([403, 'forbidden_actor']);
    await w.svc.members.put(as(ADA.did), 'edu-rto', { sub: DAN.did, role: 'bookkeeper' });
    expect(roleOf(w, DAN)).toBe('bookkeeper');
  });

  it('nobody changes or removes themselves, the owner included', async () => {
    const w = await centre();
    expect(
      await refusal(w.svc.members.put(as(BOB.did), 'edu-rto', { sub: BOB.did, role: 'owner' })),
    ).toEqual([403, 'self_change']);
    expect(await refusal(w.svc.members.remove(as(ADA.did), 'edu-rto', ADA.did))).toEqual([
      403,
      'self_change',
    ]);
  });

  it('a role without org:members:manage, or no membership at all, changes nobody', async () => {
    const w = await centre();
    expect(
      await refusal(w.svc.members.put(as(CAT.did), 'edu-rto', { sub: DAN.did, role: 'member' })),
    ).toEqual([403, 'forbidden_actor']);
    expect(
      await refusal(w.svc.members.put(as(DAN.did), 'edu-rto', { sub: CAT.did, role: 'member' })),
    ).toEqual([403, 'forbidden_actor']);
    expect(
      await refusal(
        w.svc.members.put(as('did:key:nobody'), 'edu-rto', { sub: CAT.did, role: 'member' }),
      ),
    ).toEqual([403, 'forbidden_actor']);
    expect(roleOf(w, CAT)).toBe('teacher');
    // Refusals are audited with the actor.
    expect(audited(w)[audited(w).length - 1]).toEqual(
      expect.objectContaining({
        success: false,
        errorMessage: 'forbidden_actor',
        metadata: expect.objectContaining({ actor: 'did:key:nobody' }),
      }),
    );
  });

  it('without an actor the product acts by itself, as before, and the audit says so', async () => {
    const w = await centre();
    await join(w.svc, 'edu-rto', { sub: DAN.did, role: 'admin' });
    expect(roleOf(w, DAN)).toBe('admin');
    expect(audited(w)[0]).toEqual(
      expect.objectContaining({ metadata: expect.objectContaining({ actor: null }) }),
    );
  });
});

describe('app orgs rule 10: invites and roles, on a person’s behalf', () => {
  const invite = (role: string) => parseInviteInput({ email: 'dan@example.org', role });

  it('an admin invites to a role that does not manage the org, and not to one that does', async () => {
    const w = await centre();
    await w.svc.invites.create(as(BOB.did), 'edu-rto', invite('teacher'));
    expect(await refusal(w.svc.invites.create(as(BOB.did), 'edu-rto', invite('admin')))).toEqual([
      403,
      'owner_only',
    ]);
    expect(await refusal(w.svc.invites.create(as(CAT.did), 'edu-rto', invite('member')))).toEqual([
      403,
      'forbidden_actor',
    ]);
    expect(w.invites.map((i) => i.role)).toEqual(['teacher']);
  });

  it('an admin cannot take back the owner’s invite of an admin', async () => {
    const w = await centre();
    const issued = await w.svc.invites.create(as(ADA.did), 'edu-rto', invite('admin'));
    expect(await refusal(w.svc.invites.revoke(as(BOB.did), 'edu-rto', issued.id))).toEqual([
      403,
      'owner_only',
    ]);
    await w.svc.invites.revoke(as(ADA.did), 'edu-rto', issued.id);
    expect(w.invites[0]!.revokedAt).not.toBeNull();
  });

  it('a person defines a custom role only within what they hold', async () => {
    const w = await centre();
    const putRole = (permissions: string[], actor: string) =>
      refusal(w.svc.members.putRole(as(actor), 'edu-rto', { role: 'x', name: 'X', permissions }));
    expect(await putRole(['org:billing'], BOB.did)).toEqual([403, 'forbidden_actor']);
    expect(await putRole(['edu:teach'], CAT.did)).toEqual([403, 'forbidden_actor']);
    expect(await putRole(['edu:teach', 'org:read'], BOB.did)).toEqual(
      expect.objectContaining({ slug: 'x' }),
    );
  });
});

describe('app orgs rule 10: the owner hands the org over', () => {
  it('the new owner is an owner and the old one stays on as an admin, in one step', async () => {
    const w = await centre();
    expect(await w.svc.members.transfer({ ...EDU, actor: ADA.did }, 'edu-rto', BOB.did)).toEqual([
      { sub: BOB.did, role: 'owner', status: 'active' },
      { sub: ADA.did, role: 'admin', status: 'active' },
    ]);
    expect([roleOf(w, BOB), roleOf(w, ADA)]).toEqual(['owner', 'admin']);
  });

  it('only an owner, only to another active member', async () => {
    const w = await centre();
    const transfer = (to: string, actor: string) =>
      refusal(w.svc.members.transfer({ ...EDU, actor }, 'edu-rto', to));
    expect(await transfer(CAT.did, BOB.did)).toEqual([403, 'owner_only']);
    expect(await transfer(ADA.did, ADA.did)).toEqual([403, 'self_change']);
    expect(await transfer(DAN.did, ADA.did)).toEqual([404, 'not_member']);
    expect(roleOf(w, ADA)).toBe('owner');
  });

  it('names the acting owner, always; one Inite-Actor header at most', async () => {
    const w = await centre();
    expect(await refusal(w.svc.members.transfer(EDU, 'edu-rto', BOB.did))).toEqual([
      400,
      'invalid_request',
    ]);
    expect(parseTransferInput({ to: BOB.did })).toBe(BOB.did);
    expect(parseActor(undefined)).toBeNull();
    expect(parseActor(ADA.did)).toBe(ADA.did);
    expect(() => parseActor([ADA.did, BOB.did])).toThrow(
      expect.objectContaining({ code: 'invalid_request' }),
    );
  });
});
