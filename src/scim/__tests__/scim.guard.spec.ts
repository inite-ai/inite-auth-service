import { ExecutionContext, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ScimGuard } from '../scim.guard';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { fakeSettings } from '../../common/settings/settings.test-fixture';

function ctxFor(method: string, user: unknown): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ method, user }) }),
  } as unknown as ExecutionContext;
}

/** The calling client's row: marked for provisioning unless a test says otherwise. */
let clientRow: Record<string, unknown> | null;
function guardWith(enabled: boolean): ScimGuard {
  const prisma = { oAuthClient: { findUnique: jest.fn(async () => clientRow) } };
  return new ScimGuard(fakeSettings({ SCIM_ENABLED: enabled ? 'true' : 'false' }), prisma as never);
}

describe('ScimGuard', () => {
  beforeEach(() => {
    clientRow = { clientId: 'scim-sync', active: true, firstParty: true, machineOperator: true };
    // Pass the underlying passport-jwt authentication so we test our gates only.
    jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockResolvedValue(true);
  });
  afterEach(() => jest.restoreAllMocks());

  it('404s when SCIM is disabled', async () => {
    const guard = guardWith(false);
    await expect(
      guard.canActivate(ctxFor('GET', { kind: 'machine', clientId: 'scim-sync', scope: new Set(['scim:read']) })),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a non-machine (user) principal', async () => {
    const guard = guardWith(true);
    await expect(
      guard.canActivate(ctxFor('GET', { kind: 'user', scope: new Set(['scim:read']) })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows a read with scim:read', async () => {
    const guard = guardWith(true);
    await expect(
      guard.canActivate(ctxFor('GET', { kind: 'machine', clientId: 'scim-sync', scope: new Set(['scim:read']) })),
    ).resolves.toBe(true);
  });

  it('rejects a write when only scim:read is present', async () => {
    const guard = guardWith(true);
    await expect(
      guard.canActivate(ctxFor('POST', { kind: 'machine', clientId: 'scim-sync', scope: new Set(['scim:read']) })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows a write with scim:write', async () => {
    const guard = guardWith(true);
    await expect(
      guard.canActivate(ctxFor('DELETE', { kind: 'machine', clientId: 'scim-sync', scope: new Set(['scim:write']) })),
    ).resolves.toBe(true);
  });

  // The catch-all `admin` is a person's scope: on a machine token it opens nothing.
  it('refuses a token that holds only the admin scope', async () => {
    const guard = guardWith(true);
    await expect(
      guard.canActivate(ctxFor('POST', { kind: 'machine', clientId: 'scim-sync', scope: new Set(['admin']) })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  // the scope on the token is not enough, the client row is read.
  it.each([
    ['not marked machineOperator', { clientId: 'scim-sync', active: true, firstParty: true, machineOperator: false }],
    ['marked but not first-party', { clientId: 'scim-sync', active: true, firstParty: false, machineOperator: true }],
    ['deactivated', { clientId: 'scim-sync', active: false, firstParty: true, machineOperator: true }],
    ['gone', null],
    ['self-registered, whatever its row says', { clientId: 'dcr_0123456789abcdef', active: true, firstParty: true, machineOperator: true }],
  ])('refuses a client that is %s', async (_why, row) => {
    clientRow = row;
    const guard = guardWith(true);
    await expect(
      guard.canActivate(
        ctxFor('GET', { kind: 'machine', clientId: 'scim-sync', scope: new Set(['admin', 'scim:write']) }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
