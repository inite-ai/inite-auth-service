import { apiKeyTable } from '../../organizations/membership-end.test-fixture';
import { AccountStateService } from '../../account/account-state.service';
import { AdminService } from '../../admin/admin.service';
import { ClientSuspensionService } from '../../admin/client-suspension.service';
import { PartnerRoleService } from '../../service-roles/partner-role.service';
import { SecurityEventNotWritten } from '../must-write';
import {
  captureSecurityEvents,
  withChangeTransaction,
  writtenEvents,
  type CapturedSecurityEvents,
} from '../security-events.test-fixture';
import { emailLookup } from '../../common/email-identity.test-fixture';

/**
 * The changes that are written with their event (must-write.ts), at the
 * places they are made: what the event says, and that a row the table
 * refuses stops what follows the change (the signal to relying parties, the
 * audit row) as well as the change.
 */
const USER = '00000000-0000-4000-8000-000000000001';
const OPERATOR = 'did:key:operator';
const count = (n: number) => jest.fn(async () => ({ count: n }));
const auditMock = () => ({ record: jest.fn(async () => undefined), recordRow: jest.fn(async () => undefined) });
const redis = { set: async () => undefined, get: async () => null, del: async () => undefined };

let captured: CapturedSecurityEvents;
beforeEach(() => {
  captured = captureSecurityEvents();
});
afterEach(() => captured.restore());

function accountDb(user: Record<string, unknown>) {
  return withChangeTransaction({
    $queryRaw: emailLookup(),
    user: {
      findUnique: jest.fn(async () => user),
      update: jest.fn(async () => user),
      delete: jest.fn(async () => user),
    },
    refreshToken: { updateMany: count(2) },
    magicLink: { deleteMany: count(0) },
    agent: { updateMany: count(1) },
    apiKey: apiKeyTable(),
  });
}
const person = {
  id: USER,
  did: 'did:key:u1',
  email: 'u1@example.test',
  disabledAt: null,
  disabledReason: null,
  passwordHash: 'x',
  lockoutUntil: null,
  failedLoginCount: 0,
  metadata: { roles: ['user'], plan: 'pro' },
};

describe('account state', () => {
  function build() {
    const prisma = accountDb(person);
    const audit = auditMock();
    const ssf = { emit: jest.fn(async () => undefined) };
    const service = new AccountStateService(prisma as never, redis as never, audit as never);
    // The transmitter is property-injected (account-state.service.ts).
    Object.assign(service, { ssf });
    return { prisma, audit, ssf, service };
  }

  it('disable is written with `account.disabled`, by the operator', async () => {
    const { prisma, service, audit } = build();
    await service.disable(USER, { actor: OPERATOR, reason: 'fraud' });
    expect(writtenEvents(prisma)).toEqual([
      expect.objectContaining({
        event: 'account.disabled',
        subjectUserId: USER,
        actorKind: 'operator',
        actorUserId: OPERATOR,
        details: expect.objectContaining({
          from: 'active',
          to: 'disabled',
          reason: 'fraud',
          refreshTokensRevoked: 2,
        }),
      }),
    ]);
    // One event: the audit row is written alone.
    expect(captured.lines).toHaveLength(1);
    expect(audit.record).not.toHaveBeenCalled();
    expect(audit.recordRow).toHaveBeenCalledTimes(1);
  });

  it('a disable that cannot be recorded tells no relying party and writes no audit row', async () => {
    const { prisma, service, audit, ssf } = build();
    prisma.securityEvent.create.mockRejectedValue(new Error('read-only'));
    await expect(service.disable(USER, { actor: OPERATOR })).rejects.toBeInstanceOf(SecurityEventNotWritten);
    expect(ssf.emit).not.toHaveBeenCalled();
    expect(audit.recordRow).not.toHaveBeenCalled();
    expect(captured.lines).toHaveLength(0);
  });
});

describe('operator actions on an account', () => {
  function build() {
    const prisma = accountDb(person);
    const audit = auditMock();
    const ssf = { emit: jest.fn(async () => undefined) };
    const service = new AdminService(prisma as never, {} as never, audit as never, undefined, ssf as never);
    return { prisma, audit, ssf, service };
  }

  it('a change of roles names the old and the new', async () => {
    const { prisma, service } = build();
    await service.updateUserRoles(USER, ['user', 'superadmin'], OPERATOR);
    expect(writtenEvents(prisma)).toEqual([
      expect.objectContaining({
        event: 'privilege.platform_role_changed',
        actorUserId: OPERATOR,
        subjectUserId: USER,
        details: expect.objectContaining({ old: ['user'], new: ['user', 'superadmin'] }),
      }),
    ]);
  });

  it('an edit names the fields and not their content; roles set through metadata are named', async () => {
    const { prisma, service } = build();
    await service.updateUser(
      USER,
      { name: 'Somebody Else', email: 'other@example.test', metadata: { roles: ['admin'] } },
      OPERATOR,
    );
    const [row, privilege] = writtenEvents(prisma);
    expect(row).toMatchObject({ event: 'admin.action' });
    expect(row!.details).toMatchObject({
      action: 'admin.user.updated',
      fields: ['name', 'email'],
      metadataKeys: ['roles'],
      emailChanged: true,
    });
    // Roles written through `metadata` are a change of privilege like any other.
    expect(privilege).toMatchObject({
      event: 'privilege.platform_role_changed',
      subjectUserId: USER,
      actorUserId: OPERATOR,
      details: expect.objectContaining({ old: ['user'], new: ['admin'] }),
    });
    expect(JSON.stringify([row, captured.lines])).not.toMatch(/Somebody Else|other@example\.test/);
  });

  it('a deletion is `account.deleted` by the operator; an emergency sign-out is `session.revoked`', async () => {
    const { prisma, service } = build();
    await service.revokeAllUserSessions(USER, { actor: OPERATOR, reason: 'leak' });
    await service.deleteUser(USER, OPERATOR);
    expect(writtenEvents(prisma)).toEqual([
      expect.objectContaining({
        event: 'session.revoked',
        subjectUserId: USER,
        actorUserId: OPERATOR,
        details: expect.objectContaining({ scope: 'all', cause: 'operator', reason: 'leak' }),
      }),
      expect.objectContaining({
        event: 'account.deleted',
        subjectUserId: USER,
        actorUserId: OPERATOR,
        details: expect.objectContaining({ cause: 'operator' }),
      }),
    ]);
  });

  it('a delete that cannot be recorded is not announced as a purge', async () => {
    const { prisma, service, ssf } = build();
    prisma.securityEvent.create.mockRejectedValue(new Error('read-only'));
    await expect(service.deleteUser(USER, OPERATOR)).rejects.toBeInstanceOf(SecurityEventNotWritten);
    expect(ssf.emit).not.toHaveBeenCalled();
  });

  it('an emergency kick that cannot be recorded reaches no relying party', async () => {
    const prisma = accountDb(person);
    const backchannel = { fanOut: jest.fn(async () => 1) };
    const service = new AdminService(prisma as never, {} as never, auditMock() as never, backchannel as never);
    prisma.securityEvent.create.mockRejectedValue(new Error('read-only'));
    await expect(service.revokeAllUserSessions(USER, { actor: OPERATOR })).rejects.toBeInstanceOf(
      SecurityEventNotWritten,
    );
    expect(backchannel.fanOut).not.toHaveBeenCalled();
  });
});

describe('client suspension', () => {
  function build() {
    const client = { clientId: 'partner-app', suspendedAt: null, softwareId: null, softwareFingerprint: null };
    const prisma = withChangeTransaction({
      oAuthClient: { findUnique: jest.fn(async () => client), update: jest.fn(async () => client), count: count(0) },
      refreshToken: { updateMany: count(4), findMany: jest.fn(async () => [{ userId: USER }]) },
      agent: { updateMany: count(1), findMany: jest.fn(async () => []) },
      $queryRaw: emailLookup(),
      user: { findMany: jest.fn(async () => [{ did: 'did:key:u1' }]) },
      authorizationCode: { deleteMany: count(1) },
    });
    const audit = auditMock();
    const ssf = { emit: jest.fn(async () => undefined) };
    const service = new ClientSuspensionService(prisma as never, audit as never, ssf as never);
    return { prisma, audit, ssf, service };
  }

  it('is written with its event: who, why and how much was withdrawn', async () => {
    const { prisma, service } = build();
    await service.suspend('partner-app', { actor: OPERATOR, reason: 'reported' });
    expect(writtenEvents(prisma)).toEqual([
      expect.objectContaining({
        event: 'client.suspended',
        actorUserId: OPERATOR,
        clientId: 'partner-app',
        targetType: 'client',
        details: expect.objectContaining({ reason: 'reported', authorizationCodesWithdrawn: 1 }),
      }),
    ]);
  });

  it('a suspension that cannot be recorded is refused, with no audit row', async () => {
    const { prisma, service, audit, ssf } = build();
    prisma.securityEvent.create.mockRejectedValue(new Error('read-only'));
    await expect(service.suspend('partner-app', { actor: OPERATOR, reason: 'r' })).rejects.toBeInstanceOf(
      SecurityEventNotWritten,
    );
    expect(audit.recordRow).not.toHaveBeenCalled();
    // Nobody is told of a suspension that did not happen.
    expect(ssf.emit).not.toHaveBeenCalled();
  });
});

describe('the partner role door', () => {
  function build() {
    const row = { id: USER, did: 'did:key:u1', metadata: { roles: ['user'] }, updatedAt: new Date(0) };
    const prisma = withChangeTransaction({
      $queryRaw: emailLookup(),
      user: { findMany: jest.fn(async () => [row]), updateMany: count(1) },
    });
    const audit = auditMock();
    return { prisma, audit, service: new PartnerRoleService(prisma as never, audit as never) };
  }
  const grant = { email: 'u1@example.test', code: 'acme', action: 'grant' as const };

  it('a role granted is written with the roles before and after, by the calling client', async () => {
    const { prisma, service, audit } = build();
    await service.apply({ clientId: 'inite-ai' }, grant);
    expect(writtenEvents(prisma)).toEqual([
      expect.objectContaining({
        event: 'privilege.service_role_changed',
        actorKind: 'machine',
        actorClientId: 'inite-ai',
        subjectUserId: USER,
        details: expect.objectContaining({ old: [], new: ['partner', 'partner:acme'] }),
      }),
    ]);
    expect(audit.record).not.toHaveBeenCalled();
    expect(audit.recordRow).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(captured.lines)).not.toContain('u1@example.test');
  });

  it('a role that cannot be recorded is not reported as granted', async () => {
    const { prisma, service } = build();
    prisma.securityEvent.create.mockRejectedValue(new Error('read-only'));
    await expect(service.apply({ clientId: 'inite-ai' }, grant)).rejects.toBeInstanceOf(SecurityEventNotWritten);
  });
});
