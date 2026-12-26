import type { Request, Response } from 'express';
import { withChangeTransaction } from '../../security-events/security-events.test-fixture';
import { SecurityEventNotWritten } from '../../security-events/must-write';
import { AccountStateAdminController } from '../../admin/account-state-admin.controller';
import { completeFirstFactor, connectSecondStepGate } from '../../auth/session/first-factor';
import { fakeBrowser } from '../../auth/session/session.test-fixture';
import { SecondStepService } from '../../auth/second-step/second-step.service';
import { AccountStateService } from '../account-state.service';
import { TwoFactorResetService } from '../two-factor-reset.service';

/**
 * A person who lost the authenticator and the backup codes cannot pass the
 * second step, and nothing they can do alone removes it. An operator does:
 * the factor and its backup codes go, the account's sessions end, and the
 * record says who did it to whom.
 */
const USER = '11111111-1111-4111-8111-111111111111';
const OPERATOR = 'did:key:operator';

function setup(account: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: USER,
    did: 'did:key:u1',
    twoFactorEnabled: true,
    twoFactorSecret: 'v1:secret',
    metadata: { backupCodes: ['$2a$10$hash'], isAdmin: true },
    ...account,
  };
  const prisma = withChangeTransaction({
    user: {
      findUnique: jest.fn(async () => ({ ...row })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        Object.assign(row, data),
      ),
    },
    refreshToken: { updateMany: jest.fn(async () => ({ count: 2 })) },
    magicLink: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    $executeRaw: jest.fn(async () => {
      (row.metadata as Record<string, unknown>).backupCodes = [];
      return 1;
    }),
  });
  const store = new Map<string, string>([
    [`second-factor:tries:${USER}`, '7'],
    [`second-factor:held:${USER}`, '9999999999999'],
  ]);
  const redis = {
    store,
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    del: jest.fn(async (k: string) => void store.delete(k)),
  };
  const audit = { recordRow: jest.fn(async () => undefined) };
  const accountState = new AccountStateService(prisma as never, redis as never);
  const service = new TwoFactorResetService(
    prisma as never,
    redis as never,
    accountState,
    audit as never,
  );
  return { row, prisma, redis, audit, service };
}

describe('an operator resets two-factor for a person', () => {
  it('removes the secret and the backup codes, and keeps the rest of the account', async () => {
    const { service, row, prisma } = setup();
    await expect(service.reset(USER, { actor: OPERATOR, reason: 'lost phone' })).resolves.toEqual({
      reset: true,
      refreshTokensRevoked: 2,
    });
    expect(row).toMatchObject({ twoFactorEnabled: false, twoFactorSecret: null });
    expect(row.metadata).toEqual({ backupCodes: [], isAdmin: true });
    for (const [args] of prisma.user.update.mock.calls as unknown as Array<[{ data: object }]>) {
      expect(args.data).not.toHaveProperty('metadata');
    }
  });

  it('ends the sessions of the account and forgets the wrong codes counted against the old factor', async () => {
    const { service, redis, prisma } = setup();
    await service.reset(USER, { actor: OPERATOR });
    expect(redis.store.has(`session:cutoff:${USER}`)).toBe(true);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    expect([...redis.store.keys()].filter((k) => k.startsWith('second-factor:'))).toEqual([]);
  });

  it('writes who reset whose factor in the transaction of the change, and in the audit trail', async () => {
    const { service, prisma, audit } = setup();
    await service.reset(USER, { actor: OPERATOR, reason: 'lost phone' });
    expect(prisma.securityEvent.create).toHaveBeenCalledTimes(1);
    const row = (
      prisma.securityEvent.create.mock.calls[0] as [{ data: Record<string, unknown> }]
    )[0].data;
    expect(row).toMatchObject({
      event: 'credential.changed',
      actorKind: 'operator',
      actorUserId: OPERATOR,
      subjectUserId: USER,
    });
    expect(row.details).toMatchObject({
      kind: 'totp',
      action: 'reset_by_operator',
      wasEnabled: true,
      reason: 'lost phone',
      refreshTokensRevoked: 2,
    });
    expect(audit.recordRow).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'admin.user.two_factor_reset', success: true }),
    );
  });

  it('does not reset when the event cannot be written', async () => {
    const { service, prisma, audit } = setup();
    prisma.securityEvent.create.mockRejectedValueOnce(new Error('db down'));
    await expect(service.reset(USER, { actor: OPERATOR })).rejects.toBeInstanceOf(
      SecurityEventNotWritten,
    );
    expect(audit.recordRow).not.toHaveBeenCalled();
  });

  it.each([
    ['an id that is not one', 'nope', 400],
    ['an account that does not exist', USER, 404],
  ])('refuses %s', async (_label, id, status) => {
    const { service, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue(null as never);
    await expect(service.reset(id, { actor: OPERATOR })).rejects.toMatchObject({ status });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses an account that has no two-factor to reset', async () => {
    const { service, prisma } = setup({ twoFactorEnabled: false, twoFactorSecret: null });
    await expect(service.reset(USER, { actor: OPERATOR })).rejects.toMatchObject({ status: 400 });
    expect(prisma.securityEvent.create).not.toHaveBeenCalled();
  });

  it('the admin route passes the operator and the reason', async () => {
    const twoFactor = { reset: jest.fn(async () => ({ reset: true, refreshTokensRevoked: 0 })) };
    const controller = new AccountStateAdminController({} as never, twoFactor as never);
    await controller.resetTwoFactor(USER, { reason: 'lost phone' }, {
      kind: 'user',
      did: OPERATOR,
    } as never);
    expect(twoFactor.reset).toHaveBeenCalledWith(USER, { actor: OPERATOR, reason: 'lost phone' });
  });

  it('after the reset the person signs in with the first factor alone', async () => {
    const { service, row, prisma } = setup();
    const config = { get: (_k: string, fallback?: string) => fallback ?? 'secret' };
    new SecondStepService(prisma as never, config as never, {} as never, {} as never);
    const first = {
      sessionSecret: 'secret',
      userId: USER,
      amr: ['pwd'],
      door: 'password' as const,
    };
    const before = fakeBrowser();
    await expect(
      completeFirstFactor(
        before.req as unknown as Request,
        before.res as unknown as Response,
        first,
      ),
    ).resolves.toMatchObject({ pending: true });

    await service.reset(USER, { actor: OPERATOR });
    expect(row.twoFactorEnabled).toBe(false);
    const after = fakeBrowser();
    await expect(
      completeFirstFactor(after.req as unknown as Request, after.res as unknown as Response, first),
    ).resolves.toEqual({ pending: false });
    expect(after.req.session.userId).toBe(USER);
    connectSecondStepGate(undefined);
  });
});
