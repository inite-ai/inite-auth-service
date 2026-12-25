import { withChangeTransaction } from '../../security-events/security-events.test-fixture';
import 'reflect-metadata';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import type { OAuthAuditService } from '../../audit/oauth-audit.service';
import { AdminGuard } from '../../auth/guards/admin.guard';
import { SuperadminGuard } from '../../auth/guards/superadmin.guard';
import type { AuthenticatedUser } from '../../auth/authenticated-user';
import { softwareFingerprint } from '../../oauth/client-suspension';
import type { PrismaService } from '../../prisma/prisma.service';
import { AdminClientsService } from '../admin-clients.service';
import { ClientSuspensionAdminController } from '../client-suspension-admin.controller';
import { ClientSuspensionService } from '../client-suspension.service';
import { ClientSuspensionDto } from '../dto/client-suspension.dto';

/**
 * Suspending a client is one operator action that stops it for everyone:
 * the state is written with who and why, its refresh tokens are revoked, and
 * only an operator's resume lifts it.
 */
type Row = Record<string, unknown> & { clientId: string };

function build(seed: Row[]) {
  const rows = new Map(seed.map((r) => [r.clientId, { ...r }]));
  const prisma = withChangeTransaction({
    oAuthClient: {
      findUnique: jest.fn(
        async ({ where }: { where: { clientId: string } }) => rows.get(where.clientId) ?? null,
      ),
      update: jest.fn(
        async ({ where, data }: { where: { clientId: string }; data: Record<string, unknown> }) => {
          rows.set(where.clientId, { ...rows.get(where.clientId)!, ...data });
          return rows.get(where.clientId);
        },
      ),
      count: jest.fn(async () => 2),
      delete: jest.fn(async () => ({})),
    },
    refreshToken: {
      updateMany: jest.fn(async () => ({ count: 7 })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      findMany: jest.fn(async () => [{ userId: 'u1' }, { userId: 'u2' }]),
    },
    agent: {
      findMany: jest.fn(async () => [{ userId: 'u2' }, { userId: 'u3' }]),
      updateMany: jest.fn(async () => ({ count: 2 })),
    },
    user: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => ({ did: `did:key:${id}` })),
      ),
    },
    authorizationCode: { deleteMany: jest.fn(async () => ({ count: 3 })) },
  });
  const audit = { record: jest.fn(async () => undefined), recordRow: jest.fn(async () => undefined) };
  const service = new ClientSuspensionService(
    prisma as unknown as PrismaService,
    audit as unknown as OAuthAuditService,
  );
  return { service, prisma, audit, rows };
}

const OPERATOR = { actor: 'did:key:operator', reason: 'reported by two tenants' };
const client = (over: Partial<Row> = {}): Row => ({
  clientId: 'partner-app',
  name: 'Partner App',
  redirectUris: ['https://partner.example/cb'],
  suspendedAt: null,
  softwareId: null,
  softwareFingerprint: null,
  ...over,
});

describe('suspending an OAuth client', () => {
  it('writes the state with the operator and the reason, in one transaction with the revocations', async () => {
    const { service, prisma, rows } = build([client()]);
    const result = await service.suspend('partner-app', OPERATOR);

    expect(rows.get('partner-app')).toMatchObject({
      suspendedAt: expect.any(Date),
      suspendedReason: 'reported by two tenants',
      suspendedBy: 'did:key:operator',
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      clientId: 'partner-app',
      refreshTokensRevoked: 7,
      authorizationCodesWithdrawn: 3,
      reason: 'reported by two tenants',
    });
  });

  it('revokes every live refresh token of the client, and only of that client', async () => {
    const { service, prisma } = build([client()]);
    await service.suspend('partner-app', OPERATOR);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { clientId: 'partner-app', revoked: false },
      data: { revoked: true, revokedAt: expect.any(Date) },
    });
  });

  it('erases the token pairs a rotation kept for the reuse grace, so a replay returns nothing', async () => {
    const { service, prisma } = build([client()]);
    await service.suspend('partner-app', OPERATOR);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { clientId: 'partner-app', graceReplay: { not: null } },
      data: { graceReplay: null, graceReplayUntil: null },
    });
  });

  it('withdraws its unspent authorization codes', async () => {
    const { service, prisma } = build([client()]);
    await service.suspend('partner-app', OPERATOR);
    expect(prisma.authorizationCode.deleteMany).toHaveBeenCalledWith({
      where: { clientId: 'partner-app' },
    });
  });

  it('records who and why in the audit trail', async () => {
    const { service, audit } = build([client()]);
    await service.suspend('partner-app', OPERATOR);
    expect(audit.recordRow).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'client.suspended',
        clientId: 'partner-app',
        sub: 'did:key:operator',
        success: true,
        metadata: expect.objectContaining({
          actor: 'did:key:operator',
          reason: 'reported by two tenants',
          refreshTokensRevoked: 7,
        }),
      }),
    );
  });

  it('gives a self-registered client registered before the column existed its software fingerprint', async () => {
    const legacy = client({ clientId: 'dcr_0123456789abcdef0123456789abcdef', name: 'Handy Tool' });
    const { service, rows, prisma } = build([legacy]);
    const result = await service.suspend(legacy.clientId, OPERATOR);
    const fingerprint = softwareFingerprint({
      name: 'Handy Tool',
      redirectUris: ['https://partner.example/cb'],
    });
    expect(rows.get(legacy.clientId)).toMatchObject({ softwareFingerprint: fingerprint });
    // Other live clients that say they are the same software are counted for the operator, not suspended.
    expect(prisma.oAuthClient.count).toHaveBeenCalledWith({
      where: {
        clientId: { not: legacy.clientId },
        suspendedAt: null,
        OR: [{ softwareFingerprint: fingerprint }],
      },
    });
    expect(result.sameSoftwareStillActive).toBe(2);
  });

  it('an operator-registered client gets no fingerprint: nothing registers itself under its identity', async () => {
    const { service, rows, prisma } = build([client()]);
    const result = await service.suspend('partner-app', OPERATOR);
    expect(rows.get('partner-app')?.softwareFingerprint).toBeNull();
    expect(prisma.oAuthClient.count).not.toHaveBeenCalled();
    expect(result.sameSoftwareStillActive).toBe(0);
  });

  it('refuses a client that does not exist, and one already suspended, changing nothing', async () => {
    const { service, prisma, audit } = build([
      client({ clientId: 'held', suspendedAt: new Date() }),
    ]);
    await expect(service.suspend('nobody', OPERATOR)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.suspend('held', OPERATOR)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.recordRow).not.toHaveBeenCalled();
  });
});

describe('resuming a suspended client', () => {
  it('lifts the state, records who and why, and gives no token back', async () => {
    const since = new Date('2026-12-01T00:00:00Z');
    const { service, rows, prisma, audit } = build([
      client({ suspendedAt: since, suspendedReason: 'x', suspendedBy: 'did:key:other' }),
    ]);
    const result = await service.resume('partner-app', {
      actor: 'did:key:operator',
      reason: 'vendor fixed it',
    });
    expect(rows.get('partner-app')).toMatchObject({
      suspendedAt: null,
      suspendedReason: null,
      suspendedBy: null,
    });
    expect(result).toMatchObject({ resumed: true, suspendedSince: since });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(audit.recordRow).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'client.resumed',
        sub: 'did:key:operator',
        metadata: expect.objectContaining({ reason: 'vendor fixed it' }),
      }),
    );
  });

  it('refuses a client that is not suspended, and one that does not exist', async () => {
    const { service } = build([client()]);
    await expect(service.resume('partner-app', OPERATOR)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.resume('nobody', OPERATOR)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('a suspended client cannot be deleted', () => {
  it('deleting it would let it register or be read again: refused until resumed', async () => {
    const { prisma } = build([client({ suspendedAt: new Date() }), client({ clientId: 'live' })]);
    const admin = new AdminClientsService(prisma as unknown as PrismaService);
    await expect(admin.deleteOAuthClient('partner-app')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    await expect(admin.deleteOAuthClient('live')).resolves.toEqual({ success: true });
  });
});

describe('the suspend and resume routes', () => {
  const user = { kind: 'user', did: 'did:key:operator' } as AuthenticatedUser;
  const machine = { kind: 'machine', sub: 'ops-tool' } as AuthenticatedUser;

  it('are behind the platform-operator guards', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ClientSuspensionAdminController)).toEqual([
      AdminGuard,
      SuperadminGuard,
    ]);
  });

  it('pass the operator’s DID and reason to the service', async () => {
    const suspensions = {
      suspend: jest.fn(async () => 'suspended'),
      resume: jest.fn(async () => 'resumed'),
    };
    const controller = new ClientSuspensionAdminController(
      suspensions as unknown as ClientSuspensionService,
    );
    const body = { clientId: 'https://app.example/client.json', reason: 'why' };
    await expect(controller.suspend(body, user)).resolves.toBe('suspended');
    await expect(controller.resume(body, user)).resolves.toBe('resumed');
    const by = { actor: 'did:key:operator', reason: 'why' };
    expect(suspensions.suspend).toHaveBeenCalledWith('https://app.example/client.json', by);
    expect(suspensions.resume).toHaveBeenCalledWith('https://app.example/client.json', by);
  });

  it('are a person’s action: a machine principal is refused even past the guards', async () => {
    const suspensions = { suspend: jest.fn(), resume: jest.fn() };
    const controller = new ClientSuspensionAdminController(
      suspensions as unknown as ClientSuspensionService,
    );
    const body = { clientId: 'partner-app', reason: 'why' };
    await expect(controller.suspend(body, machine)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.resume(body, machine)).rejects.toBeInstanceOf(ForbiddenException);
    expect(suspensions.suspend).not.toHaveBeenCalled();
  });

  it('need a client and a reason', async () => {
    const problems = async (body: Record<string, unknown>) =>
      (await validate(plainToInstance(ClientSuspensionDto, body))).map((e) => e.property);
    expect(await problems({ clientId: 'partner-app', reason: 'why' })).toEqual([]);
    expect(await problems({ clientId: 'partner-app' })).toEqual(['reason']);
    expect(await problems({ clientId: 'partner-app', reason: '' })).toEqual(['reason']);
    expect(await problems({ reason: 'why' })).toEqual(['clientId']);
    expect(await problems({ clientId: 'partner-app', reason: 'x'.repeat(501) })).toEqual([
      'reason',
    ]);
  });
});

/**
 * The kill switch reaches what a refresh token is not: the client's agents,
 * and the relying parties that hold a session for each person.
 */
describe('suspending a client ends its agents and tells the relying parties', () => {
  const SESSION_REVOKED = 'https://schemas.openid.net/secevent/caep/event-type/session-revoked';

  function withSignals(seed: Row[]) {
    const built = build(seed);
    const ssf = { emit: jest.fn(async (_signal: Record<string, unknown>) => undefined) };
    const service = new ClientSuspensionService(
      built.prisma as unknown as PrismaService,
      built.audit as unknown as OAuthAuditService,
      ssf as never,
    );
    return { ...built, service, ssf };
  }

  it('revokes every live agent of the client, and only of that client, in the same transaction', async () => {
    const { service, prisma } = withSignals([client()]);
    const result = await service.suspend('partner-app', OPERATOR);

    expect(prisma.agent.updateMany).toHaveBeenCalledWith({
      where: { clientId: 'partner-app', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ agentsRevoked: 2, subjectsAffected: 3 });
  });

  it('signals session-revoked once per person who had a session or an agent there', async () => {
    const { service, ssf } = withSignals([client({ companyId: 'tenant-1' })]);
    await service.suspend('partner-app', OPERATOR);

    expect(ssf.emit.mock.calls.map(([signal]) => signal)).toEqual(
      ['u1', 'u2', 'u3'].map((id) => ({
        eventType: SESSION_REVOKED,
        subject: `did:key:${id}`,
        companyId: 'tenant-1',
        claims: { reason: 'client_suspended', client_id: 'partner-app' },
      })),
    );
  });

  it('the signal carries neither the operator nor their words', async () => {
    const { service, ssf } = withSignals([client()]);
    await service.suspend('partner-app', OPERATOR);
    expect(JSON.stringify(ssf.emit.mock.calls)).not.toMatch(/operator|reported by two tenants/);
  });

  it('the security event counts the agents and the people', async () => {
    const { service, prisma } = withSignals([client()]);
    await service.suspend('partner-app', OPERATOR);
    expect(prisma.securityEvent.create.mock.calls[0]?.[0]).toMatchObject({
      data: {
        clientId: 'partner-app',
        details: expect.objectContaining({ agentsRevoked: 2, subjectsAffected: 3 }),
      },
    });
  });

  it('a signal that cannot be queued does not undo or fail the suspension', async () => {
    const { service, ssf, rows } = withSignals([client()]);
    ssf.emit.mockRejectedValue(new Error('stream store away'));
    await expect(service.suspend('partner-app', OPERATOR)).resolves.toMatchObject({ agentsRevoked: 2 });
    expect(rows.get('partner-app')).toMatchObject({ suspendedAt: expect.any(Date) });
  });

  it('a client nobody used signals nobody', async () => {
    const { service, ssf, prisma } = withSignals([client()]);
    prisma.refreshToken.findMany.mockResolvedValue([]);
    prisma.agent.findMany.mockResolvedValue([]);
    await service.suspend('partner-app', OPERATOR);
    expect(ssf.emit).not.toHaveBeenCalled();
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('resuming gives no agent back and signals nothing', async () => {
    const { service, ssf, prisma } = withSignals([client({ suspendedAt: new Date() })]);
    await service.resume('partner-app', OPERATOR);
    expect(prisma.agent.updateMany).not.toHaveBeenCalled();
    expect(ssf.emit).not.toHaveBeenCalled();
  });
});
