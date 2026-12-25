import { withChangeTransaction } from '../../security-events/security-events.test-fixture';
import { Test, TestingModule } from '@nestjs/testing';
import { AdminService } from '../admin.service';
import { AdminClientsService } from '../admin-clients.service';
import { PrismaService } from '../../prisma/prisma.service';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { BackchannelLogoutService } from '../../oauth/backchannel-logout.service';
import { SsfEmitterService } from '../../ssf/ssf-emitter.service';
import { CAEP_EVENTS } from '../../ssf/caep-event-types';

describe('AdminService', () => {
  let service: AdminService;
  let mockPrisma: {
    user: {
      findMany: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
      count: jest.Mock;
    };
    oAuthClient: {
      findMany: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
      count: jest.Mock;
    };
    passkey: { findMany: jest.Mock; count: jest.Mock; deleteMany: jest.Mock };
    wallet: { findMany: jest.Mock; count: jest.Mock; deleteMany: jest.Mock };
    refreshToken: {
      count: jest.Mock;
      deleteMany: jest.Mock;
      updateMany: jest.Mock;
    };
    authorizationCode: { count: jest.Mock; deleteMany: jest.Mock };
    $transaction: jest.Mock;
  };

  beforeEach(async () => {
    mockPrisma = {
      $transaction: jest.fn((ops: Array<Promise<unknown>>) => Promise.all(ops)),
      user: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        count: jest.fn(),
      },
      oAuthClient: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        count: jest.fn(),
      },
      passkey: {
        findMany: jest.fn(),
        count: jest.fn(),
        deleteMany: jest.fn(),
      },
      wallet: {
        findMany: jest.fn(),
        count: jest.fn(),
        deleteMany: jest.fn(),
      },
      refreshToken: {
        count: jest.fn(),
        deleteMany: jest.fn(),
        updateMany: jest.fn(),
      },
      authorizationCode: {
        count: jest.fn(),
        deleteMany: jest.fn(),
      },
    };

    // The interactive form runs against the same mock; the batch form is kept.
    withChangeTransaction(mockPrisma);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminService,
        AdminClientsService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<AdminService>(AdminService);
  });

  describe('revokeAllUserSessions', () => {
    it('revokes refresh tokens + sets lockout + audits', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: '11111111-1111-4111-8111-111111111111',
        did: 'did:key:abc',
        email: 'a@b.com',
      });
      mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 3 });
      mockPrisma.user.update.mockResolvedValue({});

      const audit = { recordRow: jest.fn().mockResolvedValue(undefined) };
      const backchannel = { fanOut: jest.fn().mockResolvedValue(2) };
      const s = new AdminService(
        mockPrisma as unknown as PrismaService,
        {} as unknown as AdminClientsService,
        audit as unknown as OAuthAuditService,
        backchannel as unknown as BackchannelLogoutService,
      );

      const result = await s.revokeAllUserSessions('11111111-1111-4111-8111-111111111111', { reason: 'leaked' });

      expect(result.success).toBe(true);
      expect(result.refreshTokensRevoked).toBe(3);
      expect(result.backchannelLogoutRecipients).toBe(2);
      expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: '11111111-1111-4111-8111-111111111111', revoked: false },
        data: { revoked: true, revokedAt: expect.any(Date) },
      });
      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: '11111111-1111-4111-8111-111111111111' },
          data: expect.objectContaining({
            failedLoginCount: 0,
            lockoutUntil: expect.any(Date),
          }),
        }),
      );
      expect(audit.recordRow).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'admin.user.sessions_revoked',
          sub: 'did:key:abc',
          success: true,
        }),
      );
    });

    it('throws 404 NotFoundException when user does not exist', async () => {
      const { NotFoundException } = await import('@nestjs/common');
      mockPrisma.user.findUnique.mockResolvedValue(null);
      const s = new AdminService(
        mockPrisma as unknown as PrismaService,
        {} as unknown as AdminClientsService,
      );
      await expect(
        s.revokeAllUserSessions('22222222-2222-4222-8222-222222222222'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws 400 BadRequestException when userId is not a UUID', async () => {
      const { BadRequestException } = await import('@nestjs/common');
      const s = new AdminService(
        mockPrisma as unknown as PrismaService,
        {} as unknown as AdminClientsService,
      );
      await expect(s.revokeAllUserSessions('not-a-uuid')).rejects.toThrow(
        BadRequestException,
      );
      // Should never touch the DB.
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('works without audit / backchannel services injected', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: '11111111-1111-4111-8111-111111111111',
        did: null,
        email: 'a@b.com',
      });
      mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.user.update.mockResolvedValue({});

      const s = new AdminService(
        mockPrisma as unknown as PrismaService,
        {} as unknown as AdminClientsService,
      );
      const result = await s.revokeAllUserSessions('11111111-1111-4111-8111-111111111111');
      expect(result.success).toBe(true);
      expect(result.backchannelLogoutRecipients).toBe(0);
    });

    it('honours custom lockoutHours, capped to 7d', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: '11111111-1111-4111-8111-111111111111', did: 'did:k', email: 'a@b.com' });
      mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.user.update.mockResolvedValue({});
      const s = new AdminService(
        mockPrisma as unknown as PrismaService,
        {} as unknown as AdminClientsService,
      );

      const before = Date.now();
      const result = await s.revokeAllUserSessions('11111111-1111-4111-8111-111111111111', { lockoutHours: 9999 });
      const lockoutMs = new Date(result.lockoutUntil).getTime();

      // Capped at 7 days
      expect(lockoutMs).toBeLessThanOrEqual(before + 7 * 24 * 60 * 60 * 1000 + 1000);
      expect(lockoutMs).toBeGreaterThanOrEqual(before + 7 * 24 * 60 * 60 * 1000 - 1000);
    });
  });

  describe('getAllUsers', () => {
    it('should return paginated users without passwordHash', async () => {
      const users = [
        { id: '1', email: 'a@b.com', passwordHash: 'secret' },
        { id: '2', email: 'c@d.com', passwordHash: 'secret2' },
      ];
      mockPrisma.user.findMany.mockResolvedValue(users);
      mockPrisma.user.count.mockResolvedValue(2);

      const result = await service.getAllUsers(1, 20);
      expect(result.users).toHaveLength(2);
      expect(
        (result.users[0]! as Record<string, unknown>).passwordHash,
      ).toBeUndefined();
      expect(result.pagination.total).toBe(2);
    });

    it('should cap limit to 100', async () => {
      mockPrisma.user.findMany.mockResolvedValue([]);
      mockPrisma.user.count.mockResolvedValue(0);
      await service.getAllUsers(1, 9999);
      expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 100 }),
      );
    });

    it('should enforce minimum limit of 1', async () => {
      mockPrisma.user.findMany.mockResolvedValue([]);
      mockPrisma.user.count.mockResolvedValue(0);
      await service.getAllUsers(1, -5);
      expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 1 }),
      );
    });
  });

  describe('updateUserRoles', () => {
    it('should set isAdmin in metadata when admin role present', async () => {
      const user = { id: '1', metadata: {} };
      mockPrisma.user.findUnique.mockResolvedValue(user);
      mockPrisma.user.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...user, ...data, passwordHash: undefined }),
      );

      await service.updateUserRoles('1', ['admin', 'user']);
      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: '1' },
          data: expect.objectContaining({
            metadata: expect.objectContaining({
              isAdmin: true,
              roles: ['admin', 'user'],
            }),
          }),
        }),
      );
    });

    it('should set isAdmin false when no admin role', async () => {
      const user = { id: '1', metadata: { isAdmin: true } };
      mockPrisma.user.findUnique.mockResolvedValue(user);
      mockPrisma.user.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...user, ...data, passwordHash: undefined }),
      );

      await service.updateUserRoles('1', ['user']);
      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: '1' },
          data: expect.objectContaining({
            metadata: expect.objectContaining({
              isAdmin: false,
              roles: ['user'],
            }),
          }),
        }),
      );
    });
  });

  // The console must never be able to leave the deployment without a superadmin.
  describe('the last superadmin', () => {
    const holder = {
      id: 's1',
      did: 'did:key:s',
      emailVerified: true,
      disabledAt: null,
      metadata: { roles: ['admin', 'superadmin'] },
    };
    const OTHER_HOLDERS = {
      where: {
        id: { not: 's1' },
        emailVerified: true,
        disabledAt: null,
        metadata: { path: ['roles'], array_contains: ['superadmin'] },
      },
    };
    beforeEach(() => {
      mockPrisma.user.findUnique.mockResolvedValue(holder);
      mockPrisma.user.update.mockResolvedValue(holder);
      mockPrisma.user.delete.mockResolvedValue(holder);
      mockPrisma.user.count.mockResolvedValue(0);
    });

    it('cannot lose the role through the roles route', async () => {
      await expect(service.updateUserRoles('s1', ['admin'])).rejects.toThrow(/last superadmin/);
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it('cannot lose the role through a metadata write', async () => {
      await expect(service.updateUser('s1', { metadata: { roles: [] } })).rejects.toThrow(
        /last superadmin/,
      );
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it('cannot have its e-mail marked unverified: the role would be on an account that cannot use it', async () => {
      await expect(service.updateUser('s1', { emailVerified: false })).rejects.toThrow(
        /last superadmin/,
      );
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it('cannot be deleted', async () => {
      await expect(service.deleteUser('s1')).rejects.toThrow(/last superadmin/);
      expect(mockPrisma.user.delete).not.toHaveBeenCalled();
    });

    it('keeps the role on an edit that leaves it alone', async () => {
      await service.updateUserRoles('s1', ['superadmin']);
      await service.updateUser('s1', { name: 'x', metadata: { note: 'y' } });
      expect(mockPrisma.user.count).not.toHaveBeenCalled();
      expect(mockPrisma.user.update).toHaveBeenCalledTimes(2);
    });

    it('can step down while another account holds the role and can use it', async () => {
      mockPrisma.user.count.mockResolvedValue(1);
      await service.updateUserRoles('s1', ['admin']);
      expect(mockPrisma.user.count).toHaveBeenCalledWith(OTHER_HOLDERS);
      expect(mockPrisma.user.update).toHaveBeenCalled();
    });

    it.each([
      ['unverified', { emailVerified: false }],
      ['disabled', { disabledAt: new Date() }],
    ])('an %s account with the role is nobody\'s last superadmin', async (_name, state) => {
      mockPrisma.user.findUnique.mockResolvedValue({ ...holder, ...state });
      await service.updateUserRoles('s1', ['admin']);
      await service.deleteUser('s1');
      expect(mockPrisma.user.count).not.toHaveBeenCalled();
    });
  });

  it('reports the admin tier of every listed user', async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: '1', metadata: { roles: ['superadmin'] } },
      { id: '2', metadata: { isAdmin: true, companyId: 'acme' } },
      { id: '3', metadata: { roles: ['user'] } },
      { id: '4', metadata: { isSuperadmin: true } },
      { id: '5', metadata: { roles: ['user', 'admin'], isAdmin: true } },
    ]);
    mockPrisma.user.count.mockResolvedValue(5);
    const { users } = await service.getAllUsers();
    expect(users.map((u) => u.adminTier)).toEqual([
      'superadmin',
      'company',
      null,
      'superadmin_by_flag',
      'unscoped',
    ]);
  });

  describe('getAllOAuthClients', () => {
    it('should return clients without clientSecretHash', async () => {
      mockPrisma.oAuthClient.findMany.mockResolvedValue([
        { clientId: 'app', clientSecretHash: 'secret', allowedScopes: ['openid'], allowedGrants: ['authorization_code'], redirectUris: ['https://a.com/callback', 'https://b.com/callback'] },
      ]);

      const result = await service.getAllOAuthClients();
      // exactly one client is mocked above
      const first = result[0]!;
      expect((first as Record<string, unknown>).clientSecretHash).toBeUndefined();
      expect(first.redirectUris).toEqual(['https://a.com/callback', 'https://b.com/callback']);
    });
  });

  describe('deleteOAuthClient', () => {
    it('deletes related grants + client atomically in one transaction', async () => {
      mockPrisma.authorizationCode.deleteMany.mockResolvedValue({ count: 0 });
      mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 0 });
      mockPrisma.oAuthClient.delete.mockResolvedValue({});

      await service.deleteOAuthClient('test-app');

      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockPrisma.authorizationCode.deleteMany).toHaveBeenCalledWith({ where: { clientId: 'test-app' } });
      expect(mockPrisma.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { clientId: 'test-app' } });
      expect(mockPrisma.oAuthClient.delete).toHaveBeenCalledWith({ where: { clientId: 'test-app' } });
    });
  });

  describe('createOAuthClient', () => {
    it('persists allowedGrants + companyId when provided', async () => {
      mockPrisma.oAuthClient.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
        ...data,
        id: 'uuid-1',
        clientSecretHash: data.clientSecretHash,
      }));

      const result = await service.createOAuthClient({
        name: 'Brain M2M',
        clientId: 'smart-chat-brain',
        redirectUris: [],
        allowedScopes: ['brain:read', 'brain:write', 'brain:admin'],
        allowedGrants: ['client_credentials'],
        companyId: 'co_smar_chat',
      });

      const persisted = mockPrisma.oAuthClient.create.mock.calls[0][0].data;
      expect(persisted.allowedScopes).toEqual([
        'brain:read', 'brain:write', 'brain:admin',
      ]);
      expect(persisted.allowedGrants).toEqual(['client_credentials']);
      expect(persisted.companyId).toBe('co_smar_chat');
      expect(result.clientSecret).toBeDefined();
      expect(result.clientSecret.length).toBeGreaterThan(20);
    });

    it('falls back to default scopes when none provided', async () => {
      mockPrisma.oAuthClient.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => data);

      await service.createOAuthClient({
        name: 'User App',
        clientId: 'user-app',
        redirectUris: ['https://app.test/callback'],
      });

      const persisted = mockPrisma.oAuthClient.create.mock.calls[0][0].data;
      expect(persisted.allowedScopes).toEqual(['openid', 'profile', 'email']);
      // allowedGrants is omitted from the prisma payload — the schema
      // default ['authorization_code', 'refresh_token'] applies.
      expect(persisted.allowedGrants).toBeUndefined();
      expect(persisted.companyId).toBeNull();
    });

    it('treats empty allowedGrants array as "use schema default"', async () => {
      mockPrisma.oAuthClient.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => data);

      await service.createOAuthClient({
        name: 'X',
        clientId: 'x',
        redirectUris: [],
        allowedGrants: [],
      });

      const persisted = mockPrisma.oAuthClient.create.mock.calls[0][0].data;
      expect(persisted.allowedGrants).toBeUndefined();
    });

    it('persists allowedAudiences for M2M clients', async () => {
      mockPrisma.oAuthClient.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => data);

      await service.createOAuthClient({
        name: 'Brain M2M',
        clientId: 'smart-chat-brain',
        redirectUris: [],
        allowedGrants: ['client_credentials'],
        allowedScopes: ['brain:read'],
        allowedAudiences: ['brain'],
        companyId: 'co_smar_chat',
      });

      const persisted = mockPrisma.oAuthClient.create.mock.calls[0][0].data;
      expect(persisted.allowedAudiences).toEqual(['brain']);
    });

    it('defaults allowedAudiences to empty array when not provided', async () => {
      mockPrisma.oAuthClient.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => data);

      await service.createOAuthClient({
        name: 'User App',
        clientId: 'user-app',
        redirectUris: ['https://app.test/callback'],
      });

      const persisted = mockPrisma.oAuthClient.create.mock.calls[0][0].data;
      expect(persisted.allowedAudiences).toEqual([]);
    });
  });

  describe('updateOAuthClient', () => {
    it('passes allowedGrants and companyId through to prisma', async () => {
      mockPrisma.oAuthClient.update.mockResolvedValue({
        clientId: 'smart-chat-brain',
        clientSecretHash: 'hash',
        allowedGrants: ['client_credentials'],
        companyId: 'co_smar_chat',
      });

      await service.updateOAuthClient('smart-chat-brain', {
        allowedGrants: ['client_credentials'],
        companyId: 'co_smar_chat',
      });

      const calledData = mockPrisma.oAuthClient.update.mock.calls[0][0].data;
      expect(calledData.allowedGrants).toEqual(['client_credentials']);
      expect(calledData.companyId).toBe('co_smar_chat');
    });

    it('returns null when the client does not exist', async () => {
      mockPrisma.oAuthClient.update.mockRejectedValue(new Error('not found'));
      const result = await service.updateOAuthClient('ghost', { name: 'X' });
      expect(result).toBeNull();
    });
  });

  describe('rotateClientSecret', () => {
    const existingClient = {
      clientId: 'test-app',
      clientSecretHash: 'old-hash',
      previousSecretHash: null,
      previousSecretExpiresAt: null,
    };

    it('moves the current hash to the previous slot with default 24h grace', async () => {
      mockPrisma.oAuthClient.findUnique.mockResolvedValue(existingClient);
      mockPrisma.oAuthClient.update.mockResolvedValue({});

      const before = Date.now();
      const result = await service.rotateClientSecret('test-app');
      const after = Date.now();

      const updatePayload = mockPrisma.oAuthClient.update.mock.calls[0][0].data;
      expect(updatePayload.previousSecretHash).toBe('old-hash');
      expect(updatePayload.clientSecretHash).not.toBe('old-hash');
      const expiresMs = updatePayload.previousSecretExpiresAt.getTime();
      expect(expiresMs).toBeGreaterThanOrEqual(before + 24 * 3600 * 1000 - 50);
      expect(expiresMs).toBeLessThanOrEqual(after + 24 * 3600 * 1000 + 50);
      expect(result!.graceWindowSeconds).toBe(24 * 3600);
      expect(result!.clientSecret.length).toBeGreaterThan(20);
    });

    it('clears the previous slot when force=true', async () => {
      mockPrisma.oAuthClient.findUnique.mockResolvedValue(existingClient);
      mockPrisma.oAuthClient.update.mockResolvedValue({});

      const result = await service.rotateClientSecret('test-app', { force: true });
      const updatePayload = mockPrisma.oAuthClient.update.mock.calls[0][0].data;
      expect(updatePayload.previousSecretHash).toBeNull();
      expect(updatePayload.previousSecretExpiresAt).toBeNull();
      expect(result!.graceWindowSeconds).toBe(0);
    });

    it('caps the grace window at 7 days', async () => {
      mockPrisma.oAuthClient.findUnique.mockResolvedValue(existingClient);
      mockPrisma.oAuthClient.update.mockResolvedValue({});

      const ridiculous = 365 * 24 * 3600;
      const result = await service.rotateClientSecret('test-app', {
        graceWindowSeconds: ridiculous,
      });
      expect(result!.graceWindowSeconds).toBe(7 * 24 * 3600);
    });

    it('returns null when the client does not exist', async () => {
      mockPrisma.oAuthClient.findUnique.mockResolvedValue(null);
      const result = await service.rotateClientSecret('ghost');
      expect(result).toBeNull();
    });
  });

  describe('deleteUser', () => {
    const userId = '11111111-1111-4111-8111-111111111111';

    function withSsf() {
      const ssf = { emit: jest.fn().mockResolvedValue(undefined) };
      const s = new AdminService(
        mockPrisma as unknown as PrismaService,
        {} as unknown as AdminClientsService,
        undefined,
        undefined,
        ssf as unknown as SsfEmitterService,
      );
      return { s, ssf };
    }

    it('tells relying parties the account is purged, by DID, after the row is gone', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ did: 'did:key:abc' });
      mockPrisma.user.delete.mockResolvedValue({});
      const { s, ssf } = withSsf();

      await s.deleteUser(userId);

      expect(mockPrisma.user.delete).toHaveBeenCalledWith({ where: { id: userId } });
      expect(ssf.emit).toHaveBeenCalledWith({
        eventType: CAEP_EVENTS.accountPurged,
        subject: 'did:key:abc',
        claims: { reason: 'admin_delete' },
      });
      expect(mockPrisma.user.delete.mock.invocationCallOrder[0]).toBeLessThan(
        ssf.emit.mock.invocationCallOrder[0]!,
      );
    });

    it('does not announce a purge when the delete fails', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ did: 'did:key:abc' });
      mockPrisma.user.delete.mockRejectedValue(new Error('fk'));
      const { s, ssf } = withSsf();

      await expect(s.deleteUser(userId)).rejects.toThrow('fk');
      expect(ssf.emit).not.toHaveBeenCalled();
    });
  });
});
