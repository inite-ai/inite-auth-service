import { createHash } from 'node:crypto';
import { AccountStateService } from '../../account/account-state.service';
import { ApiKeysService } from '../../oauth/api-keys.service';
import { SecurityEventNotWritten } from '../../security-events/must-write';
import {
  captureSecurityEvents,
  withChangeTransaction,
  writtenEvents,
  type CapturedSecurityEvents,
} from '../../security-events/security-events.test-fixture';
import { endMembership, revokeMemberKeys } from '../membership-end';
import { apiKeyTable, keyOf, standing, type KeyRow } from '../membership-end.test-fixture';
import { OrganizationsService, type OperatorScope } from '../organizations.service';

/**
 * A key issued for a person in an organisation is revoked when the person's
 * membership there ends, by whichever write ends it, with an event that
 * names who ended it; and it stays revoked when the person is taken back.
 * The organisation API of the products and SCIM are driven in their own
 * specs (app-org-team.spec.ts, scim-users.service.spec.ts).
 */
const ORG = 'org-1';
const OPERATOR = 'did:key:operator';
const SCOPE: OperatorScope = { kind: 'superadmin', operator: OPERATOR };
const allKeys = () => [
  keyOf('theirs-here', { userId: 'u1', organizationId: ORG }),
  keyOf('theirs-here-2', { userId: 'u1', organizationId: ORG }),
  keyOf('theirs-elsewhere', { userId: 'u1', organizationId: 'org-2' }),
  keyOf('another-person', { userId: 'u2', organizationId: ORG }),
  keyOf('the-organisation', { userId: null, organizationId: ORG }),
  keyOf(
    'revoked-before',
    { userId: 'u1', organizationId: ORG },
    { revoked: true, revokedAt: new Date(1) },
  ),
];
const keys = allKeys;
const ELSEWHERE = ['theirs-elsewhere', 'another-person', 'the-organisation'];

let captured: CapturedSecurityEvents;
beforeEach(() => {
  captured = captureSecurityEvents();
});
afterEach(() => captured.restore());

function db<T extends object>(rows: KeyRow[], more: T = {} as T) {
  return withChangeTransaction({ apiKey: apiKeyTable(rows), ...more });
}

describe('the keys of an ended membership', () => {
  const actor = { kind: 'operator' as const, userId: OPERATOR };

  it('revokes the person’s keys in that organisation only, and says so once per key', async () => {
    const rows = keys();
    const events = await revokeMemberKeys(db(rows) as never, {
      userId: 'u1',
      organizationId: ORG,
      cause: 'member_removed',
      actor,
    });
    expect(standing(rows)).toEqual(ELSEWHERE);
    expect(rows.find((k) => k.id === 'theirs-here')?.revokedAt).toBeInstanceOf(Date);
    // A key revoked earlier keeps the time it was revoked at.
    expect(rows.find((k) => k.id === 'revoked-before')?.revokedAt).toEqual(new Date(1));
    expect(events).toEqual(
      ['theirs-here', 'theirs-here-2'].map((id) => ({
        event: 'api_key.revoked',
        actor,
        subjectUserId: 'u1',
        orgId: ORG,
        targetType: 'api_key',
        targetId: id,
        details: { cause: 'member_removed' },
      })),
    );
  });

  it('with no organisation named, the account itself ended: its keys everywhere', async () => {
    const rows = keys();
    const events = await revokeMemberKeys(db(rows) as never, {
      userId: 'u1',
      cause: 'account_disabled',
      actor: { kind: 'system' },
    });
    expect(standing(rows)).toEqual(['another-person', 'the-organisation']);
    expect(events.map((e) => [e.orgId, (e as { targetId: string }).targetId])).toEqual([
      [ORG, 'theirs-here'],
      [ORG, 'theirs-here-2'],
      ['org-2', 'theirs-elsewhere'],
    ]);
  });

  it('a person with no key: nothing is written', async () => {
    const prisma = db(keys());
    const events = await revokeMemberKeys(prisma as never, {
      userId: 'u9',
      organizationId: ORG,
      cause: 'member_removed',
      actor,
    });
    expect(events).toEqual([]);
    expect(prisma.apiKey.updateMany).not.toHaveBeenCalled();
  });

  it('endMembership makes the write, the revoke and the events in one transaction', async () => {
    const rows = keys();
    const prisma = db(rows);
    const change = jest.fn(async () => 'written');
    const out = await endMembership(
      prisma as never,
      { userId: 'u1', organizationId: ORG, cause: 'member_removed', actor },
      change,
    );
    expect(out).toBe('written');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledWith(prisma);
    expect(
      writtenEvents(prisma).map((e) => [e.event, e.actorKind, e.actorUserId, e.targetId]),
    ).toEqual([
      ['api_key.revoked', 'operator', OPERATOR, 'theirs-here'],
      ['api_key.revoked', 'operator', OPERATOR, 'theirs-here-2'],
    ]);
    // Announced once the transaction is through.
    expect(captured.parsed().map((l) => l.event)).toEqual(['api_key.revoked', 'api_key.revoked']);
  });

  it('an event that cannot be stored fails the transaction the membership ends in', async () => {
    const prisma = db(keys());
    prisma.securityEvent.create.mockRejectedValue(new Error('table is gone'));
    await expect(
      endMembership(
        prisma as never,
        { userId: 'u1', organizationId: ORG, cause: 'member_removed', actor },
        async () => undefined,
      ),
    ).rejects.toBeInstanceOf(SecurityEventNotWritten);
    expect(captured.lines).toEqual([]);
  });
});

describe('the admin organisations API', () => {
  function build(rows: KeyRow[]) {
    const prisma = db(rows, {
      organization: { findFirst: jest.fn(async () => ({ id: ORG, companyId: 'acme' })) },
      membership: {
        upsert: jest.fn(async ({ create }: { create: object }) => ({ id: 'm1', ...create })),
        deleteMany: jest.fn(async () => ({ count: 1 })),
      },
    });
    return { prisma, service: new OrganizationsService(prisma as never) };
  }
  const event = (cause: string, id: string) =>
    expect.objectContaining({
      event: 'api_key.revoked',
      actorKind: 'operator',
      actorUserId: OPERATOR,
      subjectUserId: 'u1',
      orgId: ORG,
      targetId: id,
      details: { cause },
    });

  it('removing a member revokes their keys in the organisation, by the operator', async () => {
    const rows = keys();
    const { prisma, service } = build(rows);
    await service.removeMember(SCOPE, ORG, 'u1');
    expect(prisma.membership.deleteMany).toHaveBeenCalledWith({
      where: { organizationId: ORG, userId: 'u1' },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(standing(rows)).toEqual(ELSEWHERE);
    expect(writtenEvents(prisma)).toEqual([
      event('member_removed', 'theirs-here'),
      event('member_removed', 'theirs-here-2'),
    ]);
  });

  it.each(['suspended', 'inactive', 'pending', 'anything-else'])(
    'a membership written with status %s revokes them too',
    async (status) => {
      const rows = keys();
      const { prisma, service } = build(rows);
      const row = await service.upsertMember(SCOPE, ORG, { userId: 'u1', role: 'member', status });
      expect(row).toMatchObject({ status });
      expect(standing(rows)).toEqual(ELSEWHERE);
      expect(writtenEvents(prisma)).toEqual([
        event('member_deactivated', 'theirs-here'),
        event('member_deactivated', 'theirs-here-2'),
      ]);
    },
  );

  it('a role change that leaves the member active touches no key', async () => {
    const rows = keys();
    const { prisma, service } = build(rows);
    await service.upsertMember(SCOPE, ORG, { userId: 'u1', role: 'admin' });
    await service.upsertMember(SCOPE, ORG, { userId: 'u1', role: 'admin', status: 'active' });
    expect(standing(rows)).toHaveLength(5);
    expect(writtenEvents(prisma)).toEqual([]);
  });

  it('an organisation out of the operator’s scope: nothing is ended', async () => {
    const rows = keys();
    const { prisma, service } = build(rows);
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue(null);
    await expect(service.removeMember(SCOPE, ORG, 'u1')).rejects.toThrow('organization not found');
    expect(standing(rows)).toHaveLength(5);
  });
});

describe('a disabled account', () => {
  const U1 = '00000000-0000-4000-8000-000000000001';
  const person = {
    id: U1,
    did: 'did:key:u1',
    email: 'u1@example.test',
    disabledAt: null as Date | null,
    disabledReason: null,
    passwordHash: 'x',
    lockoutUntil: null,
    failedLoginCount: 0,
    metadata: { roles: ['user'] },
  };
  const count = (n: number) => jest.fn(async () => ({ count: n }));
  const keys = () => allKeys().map((k) => (k.userId === 'u1' ? { ...k, userId: U1 } : k));
  function build(rows: KeyRow[], user = person) {
    const prisma = db(rows, {
      user: { findUnique: jest.fn(async () => user), update: jest.fn(async () => user) },
      refreshToken: { updateMany: count(0) },
      magicLink: { deleteMany: count(0) },
      agent: { updateMany: count(0) },
    });
    const redis = { set: async () => undefined, get: async () => null, del: async () => undefined };
    const audit = {
      record: jest.fn(async () => undefined),
      recordRow: jest.fn(async () => undefined),
    };
    return {
      prisma,
      audit,
      service: new AccountStateService(prisma as never, redis as never, audit as never),
    };
  }

  it('loses its keys in every organisation, in the transaction that disables it', async () => {
    const rows = keys();
    const { prisma, service, audit } = build(rows);
    await service.disable(U1, { actor: OPERATOR, reason: 'fraud' });
    expect(standing(rows)).toEqual(['another-person', 'the-organisation']);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const written = writtenEvents(prisma);
    expect(written[0]).toMatchObject({
      event: 'account.disabled',
      details: expect.objectContaining({ apiKeysRevoked: 3 }),
    });
    expect(written.slice(1)).toEqual(
      ['theirs-here', 'theirs-here-2', 'theirs-elsewhere'].map((id) =>
        expect.objectContaining({
          event: 'api_key.revoked',
          actorKind: 'operator',
          actorUserId: OPERATOR,
          subjectUserId: U1,
          targetId: id,
          details: { cause: 'account_disabled' },
        }),
      ),
    );
    expect(audit.recordRow).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ apiKeysRevoked: 3 }) }),
    );
  });

  it('disabled by the server itself: the keys are revoked by the system', async () => {
    const rows = keys();
    const { prisma, service } = build(rows);
    await service.disable(U1, { cause: 'auto_suspend' });
    expect(writtenEvents(prisma).filter((e) => e.event === 'api_key.revoked')).toEqual(
      Array.from({ length: 3 }, () => expect.objectContaining({ actorKind: 'system' })),
    );
  });

  it('given back, it does not get them back', async () => {
    const rows = keys();
    const { service, prisma } = build(rows);
    await service.disable(U1, { actor: OPERATOR, reason: 'fraud' });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ ...person, disabledAt: new Date() });
    await service.enable(U1, { actor: OPERATOR });
    expect(standing(rows)).toEqual(['another-person', 'the-organisation']);
  });

  it('an account disabled by a row edit loses them when the operator signals it', async () => {
    const rows = keys();
    const { prisma, service } = build(rows, { ...person, disabledAt: new Date() });
    await service.signalDisabled(U1, { actor: OPERATOR });
    expect(standing(rows)).toEqual(['another-person', 'the-organisation']);
    expect(writtenEvents(prisma).map((e) => [e.event, e.actorUserId])).toEqual(
      Array.from({ length: 3 }, () => ['api_key.revoked', OPERATOR]),
    );
  });
});

describe('a member who is taken back', () => {
  const RAW = 'ik_raw_key_of_a_person';
  const keyHash = createHash('sha256').update(RAW).digest('hex');

  it('is an active member again, and the key issued before is not', async () => {
    const state: { membership: { status: string } | null } = { membership: { status: 'active' } };
    const rows = [
      keyOf(
        'k1',
        { userId: 'u1', organizationId: ORG },
        {
          keyHash,
          audience: 'brain',
          scopes: ['brain:read'],
          policyNames: [],
          expiresAt: null,
          createdAt: new Date(),
          organization: { id: ORG, companyId: 'acme' },
          user: { did: 'did:key:u1', disabledAt: null },
        },
      ),
    ];
    const prisma = db(rows, {
      organization: { findFirst: jest.fn(async () => ({ id: ORG, companyId: 'acme' })) },
      membership: {
        findUnique: jest.fn(async () => state.membership),
        upsert: jest.fn(async ({ create }: { create: { status: string } }) => {
          state.membership = { status: create.status };
          return create;
        }),
        deleteMany: jest.fn(async () => {
          state.membership = null;
          return { count: 1 };
        }),
      },
    });
    const organizations = new OrganizationsService(prisma as never);
    const apiKeys = new ApiKeysService(prisma as never);
    expect(await apiKeys.introspectionClaims(RAW)).toMatchObject({ sub: 'did:key:u1' });

    await organizations.removeMember(SCOPE, ORG, 'u1');
    expect(await apiKeys.introspectionClaims(RAW)).toBeNull();

    await organizations.upsertMember(SCOPE, ORG, { userId: 'u1', role: 'member' });
    expect(state.membership).toEqual({ status: 'active' });
    expect(rows[0]).toMatchObject({ revoked: true });
    expect(await apiKeys.introspectionClaims(RAW)).toBeNull();
  });
});
