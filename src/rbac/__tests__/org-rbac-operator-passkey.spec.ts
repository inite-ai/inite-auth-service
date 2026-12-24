import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { OrgRbacGuard } from '../org-rbac.guard';
import type { RbacService } from '../rbac.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { fakeSettings } from '../../common/settings/settings.test-fixture';

/**
 * Issue #363: the superadmin bypass of organisation RBAC is operator power
 * too. Under OPERATOR_REQUIRES_PASSKEY an operator without a recent passkey
 * is checked like any other member of the organisation.
 */
describe('org RBAC: the superadmin bypass needs a recent passkey under the rule', () => {
  function run(env: Record<string, string>, passkeyAt: Date | null, granted: string[]) {
    jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockResolvedValue(true as never);
    const rbac = { resolvePermissions: jest.fn().mockResolvedValue(new Set(granted)) };
    const guard = new OrgRbacGuard(
      { getAllAndOverride: () => ['members:write'] } as unknown as Reflector,
      rbac as unknown as RbacService,
    );
    Object.assign(guard, { settings: fakeSettings(env) });
    const user = {
      kind: 'user',
      userId: 'u1',
      metadata: { roles: ['superadmin'] },
      scope: new Set(),
      passkeyAt,
    };
    const context = {
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({
        getRequest: () => ({ user, params: { orgId: 'org-1' }, headers: {} }),
      }),
    } as unknown as ExecutionContext;
    return { attempt: guard.canActivate(context), rbac };
  }
  const ON = { OPERATOR_REQUIRES_PASSKEY: 'true' };

  afterEach(() => jest.restoreAllMocks());

  it('rule off: an operator bypasses RBAC, as before', async () => {
    const { attempt, rbac } = run({}, null, []);
    await expect(attempt).resolves.toBe(true);
    expect(rbac.resolvePermissions).not.toHaveBeenCalled();
  });

  it('rule on, fresh passkey: bypasses', async () => {
    const { attempt, rbac } = run(ON, new Date(Date.now() - 60_000), []);
    await expect(attempt).resolves.toBe(true);
    expect(rbac.resolvePermissions).not.toHaveBeenCalled();
  });

  it('rule on, no passkey: refused in an organisation where they hold nothing', async () => {
    await expect(run(ON, null, []).attempt).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rule on, no passkey: still admitted where their own membership grants it', async () => {
    const { attempt, rbac } = run(ON, null, ['members:write']);
    await expect(attempt).resolves.toBe(true);
    expect(rbac.resolvePermissions).toHaveBeenCalledWith('u1', 'org-1');
  });
});
