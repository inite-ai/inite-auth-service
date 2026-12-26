import { createHash } from 'node:crypto';
import { parseInviteInput, parseRoleInput, parseAcceptInput } from '../app-orgs.input';
import { AppOrgRefusal } from '../app-orgs';
import { ADA, BOB, EDU, EVE, SHOP, join, refusal, world } from './app-orgs.fixture';
import { keyOf, standing } from '../../organizations/membership-end.test-fixture';

/**
 * App orgs (issue #350, rules 5-9 of app-orgs.ts): members by DID, custom
 * roles, the last owner, and invites that are single-use, expire, can be
 * revoked and only join the person whose verified email they name.
 */

async function team(env: Record<string, string> = {}) {
  const w = world({ users: [ADA, BOB, EVE] }, env);
  await w.svc.orgs.upsert(EDU, 'edu-rto', { name: 'RTO', tenantId: 'rto-1', active: true });
  await w.svc.orgs.upsert(SHOP, 'shp-pizza', { name: 'Pizza', tenantId: 't1', active: true });
  return w;
}

const invite = (email: string, role = 'member', ttlDays?: number) =>
  parseInviteInput({ email, role, invitedBy: 'did:key:ada', ttlDays });

describe('app orgs: members by DID', () => {
  it('adds a person with a system role and lists them as {sub, role, status}', async () => {
    const { svc } = await team();
    expect(await svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'owner' })).toEqual({
      sub: ADA.did,
      role: 'owner',
      status: 'active',
    });
    await join(svc, 'edu-rto', { sub: BOB.did, role: 'member' });
    expect(await svc.members.list(EDU, 'edu-rto')).toEqual([
      { sub: ADA.did, role: 'owner', status: 'active' },
      { sub: BOB.did, role: 'member', status: 'active' },
    ]);
  });

  describe('rule 11: nobody is put into an org without agreeing', () => {
    const asPerson = (did: string) => ({ ...EDU, actor: did });
    async function added(env: Record<string, string> = { APP_ORG_MEMBER_NEEDS_ACCEPTANCE: 'true' }) {
      const w = await team(env);
      await w.svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'owner' });
      const put = await w.svc.members.put(asPerson(ADA.did), 'edu-rto', {
        sub: BOB.did,
        role: 'admin',
      });
      return { ...w, put };
    }

    it('with the setting off (the default) a direct add is active at once, and accepting is a no-op', async () => {
      const { svc, put } = await added({});
      expect(put).toEqual({ sub: BOB.did, role: 'admin', status: 'active' });
      expect((await svc.members.of(EDU, BOB.did)).map((m) => m.role)).toEqual(['admin']);
      expect(await svc.members.accept(asPerson(BOB.did), 'edu-rto', BOB.did)).toEqual({
        sub: BOB.did,
        role: 'admin',
        status: 'active',
      });
      // The accept route still asks for the person themself.
      expect(await refusal(svc.members.accept(EDU, 'edu-rto', BOB.did))).toEqual([
        403,
        'forbidden_actor',
      ]);
    });

    it('on: a direct add of a person who is not a member waits for them, and gives no right', async () => {
      const { svc, put } = await added();
      expect(put).toEqual({ sub: BOB.did, role: 'admin', status: 'pending' });
      expect(await svc.members.of(EDU, BOB.did)).toEqual([]);
      // Not an active member: Bob cannot act in the org, nor be handed it.
      expect(
        await refusal(svc.members.put(asPerson(BOB.did), 'edu-rto', { sub: EVE.did, role: 'member' })),
      ).toEqual([403, 'forbidden_actor']);
      expect(await refusal(svc.members.transfer(asPerson(ADA.did), 'edu-rto', BOB.did))).toEqual([
        404,
        'not_member',
      ]);
      // A second add, or a role change, does not accept for them.
      expect(
        (await svc.members.put(asPerson(ADA.did), 'edu-rto', { sub: BOB.did, role: 'member' })).status,
      ).toBe('pending');
    });

    it('only the person accepts, and then the membership is active', async () => {
      const { svc } = await added();
      for (const caller of [EDU, asPerson(ADA.did), asPerson(EVE.did)]) {
        expect(await refusal(svc.members.accept(caller, 'edu-rto', BOB.did))).toEqual([
          403,
          'forbidden_actor',
        ]);
      }
      expect(await svc.members.accept(asPerson(BOB.did), 'edu-rto', BOB.did)).toEqual({
        sub: BOB.did,
        role: 'admin',
        status: 'active',
      });
      expect((await svc.members.of(EDU, BOB.did)).map((m) => m.role)).toEqual(['admin']);
      // Accepting again changes nothing; a role change keeps them active.
      expect((await svc.members.accept(asPerson(BOB.did), 'edu-rto', BOB.did)).status).toBe('active');
      expect(
        (await svc.members.put(asPerson(ADA.did), 'edu-rto', { sub: BOB.did, role: 'member' })).status,
      ).toBe('active');
    });

    it('there is nothing to accept for a person nobody added, or in another product’s org', async () => {
      const { svc } = await added();
      expect(await refusal(svc.members.accept(asPerson(EVE.did), 'edu-rto', EVE.did))).toEqual([
        404,
        'not_member',
      ]);
      expect(
        await refusal(svc.members.accept({ ...SHOP, actor: BOB.did }, 'edu-rto', BOB.did)),
      ).toEqual([404, 'org_not_found']);
    });
  });

  it("a DID no person has is unknown_user; a role that is neither system nor the org's is invalid_role", async () => {
    const { svc, members } = await team();
    expect(
      await refusal(svc.members.put(EDU, 'edu-rto', { sub: 'did:key:nobody', role: 'member' })),
    ).toEqual([404, 'unknown_user']);
    expect(
      await refusal(svc.members.put(EDU, 'edu-rto', { sub: BOB.did, role: 'trainer' })),
    ).toEqual([400, 'invalid_role']);
    expect(
      await refusal(svc.members.put(EDU, 'edu-rto', { sub: BOB.did, role: 'constructor' })),
    ).toEqual([400, 'invalid_role']);
    expect(members).toEqual([]);
  });

  it('a custom role of the org is a role there, and only there', async () => {
    const { svc } = await team();
    await svc.members.putRole(EDU, 'edu-rto', {
      role: 'trainer',
      ...parseRoleInput('trainer', { name: 'Trainer', permissions: ['lesson:approve'] }),
    });
    await svc.orgs.upsert(EDU, 'edu-other', { name: 'Other', tenantId: 'rto-2', active: true });
    expect((await svc.members.put(EDU, 'edu-rto', { sub: BOB.did, role: 'trainer' })).role).toBe(
      'trainer',
    );
    expect(
      await refusal(svc.members.put(EDU, 'edu-other', { sub: BOB.did, role: 'trainer' })),
    ).toEqual([400, 'invalid_role']);
  });

  it("GET /members/:sub answers the caller's orgs the person is in, and no other client's", async () => {
    const { svc, orgs } = await team();
    await svc.members.put(EDU, 'edu-rto', { sub: BOB.did, role: 'member' });
    await svc.members.put(SHOP, 'shp-pizza', { sub: BOB.did, role: 'admin' });
    expect(await svc.members.of(EDU, BOB.did)).toEqual([
      { id: orgs[0]!.id, slug: 'edu-rto', tenantId: 'rto-1', role: 'member' },
    ]);
    expect(await svc.members.of(EDU, ADA.did)).toEqual([]);
  });

  it('removes a member; removing one who is not is a no-op', async () => {
    const { svc, members } = await team();
    await svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'owner' });
    await join(svc, 'edu-rto', { sub: BOB.did, role: 'member' });
    await svc.members.remove(EDU, 'edu-rto', BOB.did);
    await svc.members.remove(EDU, 'edu-rto', BOB.did);
    expect(members.map((m) => m.userId)).toEqual([ADA.id]);
  });
});

describe('app orgs: a removed member’s API keys in the org', () => {
  async function withKeys() {
    const w = await team();
    await w.svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'owner' });
    await join(w.svc, 'edu-rto', { sub: BOB.did, role: 'member' });
    const here = w.orgs[0]!.id;
    w.keys.push(
      keyOf('bob-here', { userId: BOB.id, organizationId: here }),
      keyOf('bob-elsewhere', { userId: BOB.id, organizationId: 'another-org' }),
      keyOf('ada-here', { userId: ADA.id, organizationId: here }),
      keyOf('the-org', { userId: null, organizationId: here }),
    );
    return { ...w, here };
  }
  const LEFT = ['bob-elsewhere', 'ada-here', 'the-org'];

  it('removed by the product: revoked with the membership, by the product', async () => {
    const w = await withKeys();
    await w.svc.members.remove(EDU, 'edu-rto', BOB.did);
    expect(w.members.map((m) => m.userId)).toEqual([ADA.id]);
    expect(standing(w.keys)).toEqual(LEFT);
    expect(w.events).toEqual([
      expect.objectContaining({
        event: 'api_key.revoked',
        actorKind: 'machine',
        actorClientId: EDU.clientId,
        subjectUserId: BOB.id,
        orgId: w.here,
        targetType: 'api_key',
        targetId: 'bob-here',
        details: { cause: 'member_removed' },
      }),
    ]);
  });

  it('removed on a person’s behalf: by that person; a person the rules refuse revokes nothing', async () => {
    const byOwner = await withKeys();
    await byOwner.svc.members.remove({ ...EDU, actor: ADA.did }, 'edu-rto', BOB.did);
    expect(standing(byOwner.keys)).toEqual(LEFT);
    expect(byOwner.events).toEqual([
      expect.objectContaining({
        actorKind: 'person',
        actorUserId: ADA.did,
        actorClientId: EDU.clientId,
        targetId: 'bob-here',
      }),
    ]);
    const refused = await withKeys();
    expect(
      await refusal(refused.svc.members.remove({ ...EDU, actor: BOB.did }, 'edu-rto', ADA.did)),
    ).toEqual([403, 'forbidden_actor']);
    expect(standing(refused.keys)).toHaveLength(4);
    expect(refused.events).toEqual([]);
  });

  it('added again, the person is a member and the old key is still revoked', async () => {
    const w = await withKeys();
    await w.svc.members.remove(EDU, 'edu-rto', BOB.did);
    await join(w.svc, 'edu-rto', { sub: BOB.did, role: 'member' });
    expect(w.members.find((m) => m.userId === BOB.id)).toMatchObject({ status: 'active' });
    expect(standing(w.keys)).toEqual(LEFT);
  });

  it('a removal that is refused revokes nothing, and a role change touches no key', async () => {
    const w = await withKeys();
    w.keys.push(keyOf('ada-here-2', { userId: ADA.id, organizationId: w.here }));
    expect(await refusal(w.svc.members.remove(EDU, 'edu-rto', ADA.did))).toEqual([409, 'last_owner']);
    await w.svc.members.put(EDU, 'edu-rto', { sub: BOB.did, role: 'admin' });
    await w.svc.members.put(EDU, 'edu-rto', { sub: BOB.did, role: 'member' });
    expect(standing(w.keys)).toHaveLength(5);
    expect(w.events).toEqual([]);
  });

  it('a direct add never takes an active member’s place away, whatever the acceptance rule', async () => {
    const w = await team({ APP_ORG_MEMBER_NEEDS_ACCEPTANCE: 'true' });
    await w.svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'owner' });
    await join(w.svc, 'edu-rto', { sub: BOB.did, role: 'member' });
    await w.svc.members.put(EDU, 'edu-rto', { sub: BOB.did, role: 'admin' });
    await w.svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'owner' });
    expect(w.members.map((m) => m.status)).toEqual(['active', 'active']);
  });
});

describe('app orgs: the last owner stays', () => {
  it('cannot be demoted or removed; with a second owner both can', async () => {
    const { svc, members, prisma } = await team();
    await svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'owner' });
    expect(await refusal(svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'admin' }))).toEqual(
      [409, 'last_owner'],
    );
    expect(await refusal(svc.members.remove(EDU, 'edu-rto', ADA.did))).toEqual([409, 'last_owner']);
    expect(members[0]!.role).toBe('owner');
    await join(svc, 'edu-rto', { sub: BOB.did, role: 'owner' });
    await svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'admin' });
    expect(await refusal(svc.members.remove(EDU, 'edu-rto', BOB.did))).toEqual([409, 'last_owner']);
    // Every membership write held the org row first.
    expect((prisma.$queryRaw as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(5);
  });

  it('an accepted invite does not demote the last owner either', async () => {
    const { svc, invites } = await team();
    await svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'owner' });
    const { token } = await svc.invites.create(EDU, 'edu-rto', invite('ada@example.org'));
    expect(await refusal(svc.invites.accept(EDU, { token, sub: ADA.did }))).toEqual([
      409,
      'last_owner',
    ]);
    expect(invites[0]!.acceptedAt).toBeNull();
  });
});

describe('app orgs: custom roles', () => {
  it("lists the system roles then the org's own; a system slug is refused", async () => {
    const { svc } = await team();
    await svc.members.putRole(EDU, 'edu-rto', {
      role: 'trainer',
      name: 'Trainer',
      permissions: ['lesson:approve'],
    });
    await svc.members.putRole(EDU, 'edu-rto', {
      role: 'trainer',
      name: 'Lead trainer',
      permissions: ['lesson:*'],
    });
    const roles = await svc.members.roles(EDU, 'edu-rto');
    expect(roles.filter((r) => r.system).map((r) => r.slug)).toEqual(
      expect.arrayContaining(['owner', 'admin', 'member']),
    );
    expect(roles.filter((r) => !r.system)).toEqual([
      { slug: 'trainer', name: 'Lead trainer', permissions: ['lesson:*'], system: false },
    ]);
    for (const s of ['owner', 'admin', 'customer']) {
      expect(() => parseRoleInput(s, { name: 'X', permissions: [] })).toThrow(
        expect.objectContaining({ code: 'reserved_role' }),
      );
    }
    expect(() => parseRoleInput('god', { name: 'X', permissions: ['*'] })).toThrow(AppOrgRefusal);
  });
});

describe("app orgs: another client sees nothing of this one's team", () => {
  it("every member, role and invite route of another client's org is 404", async () => {
    const { svc, members, roles, invites } = await team();
    const issued = await svc.invites.create(SHOP, 'shp-pizza', invite('bob@example.org'));
    const calls = [
      svc.members.list(EDU, 'shp-pizza'),
      svc.members.put(EDU, 'shp-pizza', { sub: BOB.did, role: 'owner' }),
      svc.members.remove(EDU, 'shp-pizza', BOB.did),
      svc.members.roles(EDU, 'shp-pizza'),
      svc.members.putRole(EDU, 'shp-pizza', { role: 'x', name: 'X', permissions: [] }),
      svc.invites.create(EDU, 'shp-pizza', invite('bob@example.org')),
      svc.invites.pending(EDU, 'shp-pizza'),
      svc.invites.revoke(EDU, 'shp-pizza', issued.id),
    ];
    for (const c of calls) expect(await refusal(c)).toEqual([404, 'org_not_found']);
    // Its own org, another's invite id: 404 too.
    expect(await refusal(svc.invites.revoke(EDU, 'edu-rto', issued.id))).toEqual([
      404,
      'invite_not_found',
    ]);
    expect(await refusal(svc.invites.accept(EDU, { token: issued.token, sub: BOB.did }))).toEqual([
      404,
      'invite_not_found',
    ]);
    expect([members.length, roles.length, invites.length, invites[0]!.revokedAt]).toEqual([
      0,
      0,
      1,
      null,
    ]);
  });
});

describe('app orgs: invites', () => {
  it('issues a token once, keeps only its SHA-256, and lists pending invites without it', async () => {
    const { svc, invites } = await team();
    const issued = await svc.invites.create(EDU, 'edu-rto', invite(' Bob@Example.org '));
    expect(Object.keys(issued).sort()).toEqual(['expiresAt', 'id', 'token']);
    expect(invites[0]!.tokenHash).toBe(createHash('sha256').update(issued.token).digest('hex'));
    expect(JSON.stringify(invites)).not.toContain(issued.token);
    const listed = await svc.invites.pending(EDU, 'edu-rto');
    expect(listed).toEqual([
      {
        id: issued.id,
        email: 'bob@example.org',
        role: 'member',
        expiresAt: issued.expiresAt,
        invitedBy: 'did:key:ada',
      },
    ]);
    expect(JSON.stringify(listed)).not.toContain(issued.token);
  });

  it('expires in 14 days by default, at most 30', async () => {
    const { svc } = await team();
    const days = (iso: string) => Math.round((Date.parse(iso) - Date.now()) / 86_400_000);
    expect(
      days((await svc.invites.create(EDU, 'edu-rto', invite('bob@example.org'))).expiresAt),
    ).toBe(14);
    expect(
      days(
        (await svc.invites.create(EDU, 'edu-rto', invite('bob@example.org', 'member', 30)))
          .expiresAt,
      ),
    ).toBe(30);
    for (const ttlDays of [31, 0, 1.5, '7']) {
      expect(() => parseInviteInput({ email: 'b@example.org', role: 'member', ttlDays })).toThrow(
        AppOrgRefusal,
      );
    }
  });

  it('the invited person joins with its role, once; the invite records who and when', async () => {
    const { svc, invites, members, orgs } = await team();
    const { token } = await svc.invites.create(EDU, 'edu-rto', invite('bob@example.org', 'admin'));
    expect(await svc.invites.accept(EDU, { token, sub: BOB.did })).toEqual({
      id: orgs[0]!.id,
      slug: 'edu-rto',
      tenantId: 'rto-1',
      role: 'admin',
    });
    expect(members).toEqual([
      { userId: BOB.id, organizationId: orgs[0]!.id, role: 'admin', status: 'active' },
    ]);
    expect(invites[0]).toMatchObject({ acceptedBy: BOB.did, acceptedAt: expect.any(Date) });
    expect(await refusal(svc.invites.accept(EDU, { token, sub: BOB.did }))).toEqual([
      409,
      'invite_used',
    ]);
    expect(await svc.invites.pending(EDU, 'edu-rto')).toEqual([]);
  });

  it('matches the verified email case-insensitively', async () => {
    const { svc } = await team();
    const { token } = await svc.invites.create(EDU, 'edu-rto', invite('ADA@example.ORG'));
    expect((await svc.invites.accept(EDU, { token, sub: ADA.did })).role).toBe('member');
  });

  it("refuses another person's email, an unverified one, an unknown DID, and changes nothing", async () => {
    const { svc, members, invites } = await team();
    const { token } = await svc.invites.create(EDU, 'edu-rto', invite('eve@example.org'));
    expect(await refusal(svc.invites.accept(EDU, { token, sub: BOB.did }))).toEqual([
      403,
      'email_mismatch',
    ]);
    expect(await refusal(svc.invites.accept(EDU, { token, sub: EVE.did }))).toEqual([
      403,
      'email_unverified',
    ]);
    expect(await refusal(svc.invites.accept(EDU, { token, sub: 'did:key:nobody' }))).toEqual([
      404,
      'unknown_user',
    ]);
    expect([members.length, invites[0]!.acceptedAt]).toEqual([0, null]);
  });

  it('an expired invite fails; a revoked one is gone; an unknown token is not found', async () => {
    const { svc, invites } = await team();
    const a = await svc.invites.create(EDU, 'edu-rto', invite('bob@example.org'));
    invites[0]!.expiresAt = new Date(Date.now() - 1000);
    expect(await refusal(svc.invites.accept(EDU, { token: a.token, sub: BOB.did }))).toEqual([
      410,
      'invite_expired',
    ]);
    const b = await svc.invites.create(EDU, 'edu-rto', invite('bob@example.org'));
    await svc.invites.revoke(EDU, 'edu-rto', b.id);
    await svc.invites.revoke(EDU, 'edu-rto', b.id);
    expect(await refusal(svc.invites.accept(EDU, { token: b.token, sub: BOB.did }))).toEqual([
      404,
      'invite_not_found',
    ]);
    expect(await refusal(svc.invites.accept(EDU, { token: 'x'.repeat(43), sub: BOB.did }))).toEqual(
      [404, 'invite_not_found'],
    );
    expect(() => parseAcceptInput({ token: 'short', sub: BOB.did })).toThrow(
      expect.objectContaining({ code: 'invite_not_found' }),
    );
  });

  it('an accepted invite cannot be revoked', async () => {
    const { svc } = await team();
    const { id, token } = await svc.invites.create(EDU, 'edu-rto', invite('bob@example.org'));
    await svc.invites.accept(EDU, { token, sub: BOB.did });
    expect(await refusal(svc.invites.revoke(EDU, 'edu-rto', id))).toEqual([409, 'invite_used']);
  });
});

describe('app orgs: the audit', () => {
  it('records every write and refusal as app_orgs.*, with no email and no token in it', async () => {
    const { svc, audit } = await team();
    await svc.members.put(EDU, 'edu-rto', { sub: ADA.did, role: 'owner' });
    const { id, token } = await svc.invites.create(EDU, 'edu-rto', invite('bob@example.org'));
    await refusal(svc.invites.accept(EDU, { token, sub: ADA.did }));
    await svc.invites.accept(EDU, { token, sub: BOB.did });
    await refusal(svc.members.remove(EDU, 'edu-rto', ADA.did));
    const calls = audit.record.mock.calls.map(([e]) => e);
    expect(calls.map((e) => [e.event, e.success, e.errorMessage]).slice(2)).toEqual([
      ['app_orgs.member_upsert', true, null],
      ['app_orgs.invite_create', true, null],
      ['app_orgs.invite_accept', false, 'email_mismatch'],
      ['app_orgs.invite_accept', true, null],
      ['app_orgs.member_remove', false, 'last_owner'],
    ]);
    const text = JSON.stringify(calls);
    expect(text).not.toContain(token);
    expect(text.toLowerCase()).not.toContain('example.org');
    expect(text).toContain(id);
  });
});
