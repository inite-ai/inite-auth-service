import { ConflictException, NotFoundException } from '@nestjs/common';
import { ScimUsersService } from '../scim-users.service';
import { PrismaService } from '../../prisma/prisma.service';
import { IdentityService } from '../../identity/identity.service';
import { SsfEmitterService } from '../../ssf/ssf-emitter.service';
import { CAEP_EVENTS } from '../../ssf/caep-event-types';
import { emailLookup } from '../../common/email-identity.test-fixture';
import {
  apiKeyTable,
  keyOf,
  standing,
  type KeyRow,
} from '../../organizations/membership-end.test-fixture';
import {
  withChangeTransaction,
  writtenEvents,
} from '../../security-events/security-events.test-fixture';

const BASE = 'https://auth.example.com';
const org = { id: 'org-1', companyId: 'co-1' };
const user = {
  id: 'u1',
  did: 'did:key:abc',
  email: 'a@b.com',
  name: 'Ada',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

function setup(overrides: Record<string, unknown> = {}, keys: KeyRow[] = []) {
  const prisma = withChangeTransaction({
    organization: { findUnique: jest.fn().mockResolvedValue(org) },
    membership: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockImplementation(({ data }) => ({ id: 'm1', ...data })),
      update: jest.fn().mockImplementation(({ data }) => ({ id: 'm1', ...data })),
    },
    $queryRaw: emailLookup(),
    user: { update: jest.fn() },
    apiKey: apiKeyTable(keys),
    ...overrides,
  });
  const identity = {
    getIdentityByEmail: jest.fn().mockResolvedValue(null),
    createIdentity: jest.fn().mockResolvedValue(user),
  };
  const ssf = { emit: jest.fn().mockResolvedValue(undefined) };
  const svc = new ScimUsersService(
    prisma as unknown as PrismaService,
    identity as unknown as IdentityService,
    ssf as unknown as SsfEmitterService,
  );
  return { svc, prisma, identity, ssf };
}

describe('ScimUsersService', () => {
  it('creates a user + tenant membership and returns the SCIM resource', async () => {
    const { svc, identity, prisma } = setup();
    const result = await svc.createUser(
      'co-1',
      { userName: 'a@b.com', externalId: 'ext-1', name: { formatted: 'Ada' } },
      BASE,
    );
    expect(identity.createIdentity).toHaveBeenCalledWith('a@b.com', 'Ada');
    // The directory opened this account: recorded, so its SAML connection may sign it in by address.
    expect(prisma.membership.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: 'u1', organizationId: 'org-1', provisionedAt: expect.any(Date) }),
    });
    expect(result.userName).toBe('a@b.com');
    expect(result.externalId).toBe('ext-1');
    expect(result.active).toBe(true);
  });

  it('reuses an existing user instead of recreating', async () => {
    const { svc, identity } = setup();
    identity.getIdentityByEmail.mockResolvedValue(user);
    await svc.createUser('co-1', { userName: 'a@b.com' }, BASE);
    expect(identity.createIdentity).not.toHaveBeenCalled();
  });

  it('a membership added to an account that already existed is not marked as provisioned', async () => {
    const { svc, identity, prisma } = setup();
    identity.getIdentityByEmail.mockResolvedValue(user);
    await svc.createUser('co-1', { userName: 'a@b.com', externalId: 'ext-1' }, BASE);
    expect(prisma.membership.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: 'u1', externalId: 'ext-1', provisionedAt: null }),
    });
  });

  it('re-provisioning an existing membership leaves who opened the account as it was', async () => {
    const { svc, identity, prisma } = setup();
    identity.getIdentityByEmail.mockResolvedValue(user);
    prisma.membership.findUnique.mockResolvedValue({ id: 'm1', status: 'inactive', externalId: null });
    await svc.createUser('co-1', { userName: 'a@b.com' }, BASE);
    expect(prisma.membership.update.mock.calls[0][0].data).not.toHaveProperty('provisionedAt');
  });

  it('409s when an active membership already exists (uniqueness)', async () => {
    const { svc, identity, prisma } = setup();
    identity.getIdentityByEmail.mockResolvedValue(user);
    prisma.membership.findUnique.mockResolvedValue({ id: 'm1', status: 'active' });
    await expect(
      svc.createUser('co-1', { userName: 'a@b.com' }, BASE),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reactivates an inactive membership on re-provision', async () => {
    const { svc, identity, prisma } = setup();
    identity.getIdentityByEmail.mockResolvedValue(user);
    prisma.membership.findUnique.mockResolvedValue({ id: 'm1', status: 'inactive', externalId: null });
    const result = await svc.createUser('co-1', { userName: 'a@b.com' }, BASE);
    expect(prisma.membership.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'active' }) }),
    );
    expect(result.active).toBe(true);
  });

  it('404s when the tenant has no organization', async () => {
    const { svc, prisma } = setup();
    prisma.organization.findUnique.mockResolvedValue(null);
    await expect(svc.createUser('co-x', { userName: 'a@b.com' }, BASE)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('filters list by userName eq', async () => {
    const { svc, prisma } = setup();
    prisma.membership.findMany.mockResolvedValue([{ ...{ id: 'm1', status: 'active', externalId: null }, user }]);
    prisma.membership.count.mockResolvedValue(1);
    const list = await svc.listUsers('co-1', { filter: 'userName eq "A@b.com"' }, BASE);
    expect(prisma.membership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: 'org-1', user: { email: { in: ['A@b.com', 'a@b.com'] } } } }),
    );
    expect(list.totalResults).toBe(1);
    expect((list.Resources as unknown[]).length).toBe(1);
  });

  it('deactivateUser flips the membership and emits a CAEP account-disabled event', async () => {
    const { svc, prisma, ssf } = setup();
    prisma.membership.findFirst.mockResolvedValue({ id: 'm1', status: 'active', externalId: null, user });
    await svc.deactivateUser('co-1', 'u1');
    expect(prisma.membership.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'inactive' }) }),
    );
    expect(ssf.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: CAEP_EVENTS.accountDisabled,
        subject: 'did:key:abc',
        companyId: 'co-1',
      }),
    );
  });

  describe('a deprovisioned person’s API keys in the tenant', () => {
    const member = (status: string) => ({
      id: 'm1',
      userId: 'u1',
      organizationId: 'org-1',
      status,
      externalId: null,
      user,
    });
    const keys = () => [
      keyOf('theirs-here', { userId: 'u1', organizationId: 'org-1' }),
      keyOf('theirs-elsewhere', { userId: 'u1', organizationId: 'org-2' }),
      keyOf('another-person', { userId: 'u2', organizationId: 'org-1' }),
      keyOf('the-tenant', { userId: null, organizationId: 'org-1' }),
    ];
    const left = ['theirs-elsewhere', 'another-person', 'the-tenant'];
    const ways: Array<[string, (svc: ScimUsersService) => Promise<unknown>]> = [
      ['DELETE', (svc) => svc.deactivateUser('co-1', 'u1')],
      [
        'PATCH active=false',
        (svc) =>
          svc.patchUser({
            companyId: 'co-1',
            id: 'u1',
            operations: [{ op: 'replace', path: 'active', value: false }],
            baseUrl: BASE,
          }),
      ],
      [
        'PUT active=false',
        (svc) =>
          svc.replaceUser({
            companyId: 'co-1',
            id: 'u1',
            body: { userName: 'a@b.com', active: false },
            baseUrl: BASE,
          }),
      ],
    ];

    it.each(ways)('%s revokes them, with the membership and with an event each', async (_n, run) => {
      const rows = keys();
      const { svc, prisma } = setup({}, rows);
      prisma.membership.findFirst.mockResolvedValue(member('active'));
      await run(svc);
      expect(prisma.membership.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'inactive' }) }),
      );
      expect(standing(rows)).toEqual(left);
      expect(rows[0]?.revokedAt).toBeInstanceOf(Date);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(writtenEvents(prisma)).toEqual([
        expect.objectContaining({
          event: 'api_key.revoked',
          actorKind: 'machine',
          subjectUserId: 'u1',
          orgId: 'org-1',
          targetType: 'api_key',
          targetId: 'theirs-here',
          details: { cause: 'member_deactivated' },
        }),
      ]);
    });

    it('provisioned again, the person is active and the old key is still revoked', async () => {
      const rows = keys();
      const { svc, prisma } = setup({}, rows);
      prisma.membership.findFirst.mockResolvedValue(member('active'));
      await svc.deactivateUser('co-1', 'u1');
      prisma.membership.findFirst.mockResolvedValue(member('inactive'));
      await svc.patchUser({
        companyId: 'co-1',
        id: 'u1',
        operations: [{ op: 'replace', path: 'active', value: true }],
        baseUrl: BASE,
      });
      expect(prisma.membership.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'active' }) }),
      );
      expect(standing(rows)).toEqual(left);
      expect(writtenEvents(prisma)).toHaveLength(1);
    });

    it('a change that leaves the person active touches no key', async () => {
      const rows = keys();
      const { svc, prisma } = setup({}, rows);
      prisma.membership.findFirst.mockResolvedValue(member('active'));
      await svc.replaceUser({
        companyId: 'co-1',
        id: 'u1',
        body: { userName: 'a@b.com', externalId: 'ext-2' },
        baseUrl: BASE,
      });
      expect(standing(rows)).toHaveLength(4);
      expect(writtenEvents(prisma)).toEqual([]);
    });
  });

  it('getUser 404s when the user has no membership in the tenant', async () => {
    const { svc, prisma } = setup();
    prisma.membership.findFirst.mockResolvedValue(null);
    await expect(svc.getUser('co-1', 'nope', BASE)).rejects.toBeInstanceOf(NotFoundException);
  });
});
