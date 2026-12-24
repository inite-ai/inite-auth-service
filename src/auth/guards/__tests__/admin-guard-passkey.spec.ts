import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { AdminGuard } from '../admin.guard';
import { SuperadminGuard } from '../superadmin.guard';
import { JwtAuthGuard } from '../jwt-auth.guard';
import type { AuthenticatedUser } from '../../authenticated-user';
import { fakeSettings } from '../../../common/settings/settings.test-fixture';

/**
 * Issue #363: with OPERATOR_REQUIRES_PASSKEY on, Auth's own admin API admits
 * an operator only on a token that states a recent passkey ceremony, and says
 * so in a way the admin page can turn into a passkey prompt.
 */
describe('admin API: an operator needs a recent passkey', () => {
  const headers: Record<string, string> = {};

  function contextFor(user: unknown): ExecutionContext {
    return {
      getHandler: () => () => undefined,
    switchToHttp: () => ({
        getRequest: () => ({ user }),
        getResponse: () => ({ setHeader: (k: string, v: string) => (headers[k] = v) }),
      }),
    } as unknown as ExecutionContext;
  }

  function guard<T extends AdminGuard>(Guard: new () => T, env: Record<string, string>): T {
    // Authentication itself (passport) is not under test.
    jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockResolvedValue(true as never);
    const g = new Guard();
    Object.assign(g, { settings: fakeSettings(env) });
    return g;
  }

  const ON = { OPERATOR_REQUIRES_PASSKEY: 'true' };
  const operator = (passkeyAt: Date | null) =>
    ({
      kind: 'user',
      userId: 'u1',
      metadata: { roles: ['superadmin'] },
      scope: new Set(),
      passkeyAt,
    }) as unknown as AuthenticatedUser;

  beforeEach(() => Object.keys(headers).forEach((k) => delete headers[k]));
  afterEach(() => jest.restoreAllMocks());

  it('flag off: an operator on a password token is admitted, as before', async () => {
    await expect(guard(AdminGuard, {}).canActivate(contextFor(operator(null)))).resolves.toBe(true);
  });

  it('flag on: refused without a passkey ceremony, with a step-up answer', async () => {
    const attempt = guard(AdminGuard, ON).canActivate(contextFor(operator(null)));
    await expect(attempt).rejects.toBeInstanceOf(ForbiddenException);
    await attempt.catch((e: ForbiddenException) => {
      expect(e.getResponse()).toMatchObject({
        error: 'passkey_step_up_required',
        acr_values: 'phr',
        max_age: 43200,
      });
    });
    expect(headers['WWW-Authenticate']).toContain('insufficient_user_authentication');
  });

  it('flag on: refused when the ceremony is older than the age', async () => {
    const old = new Date(Date.now() - 13 * 3600 * 1000);
    await expect(
      guard(SuperadminGuard, ON).canActivate(contextFor(operator(old))),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('flag on: admitted on a fresh ceremony', async () => {
    const fresh = new Date(Date.now() - 60 * 1000);
    await expect(guard(SuperadminGuard, ON).canActivate(contextFor(operator(fresh)))).resolves.toBe(
      true,
    );
  });

  it('flag on: a company admin is not an operator and is unchanged; a machine token is refused as ever', async () => {
    const scoped = {
      kind: 'user',
      userId: 'u2',
      metadata: { roles: ['admin'], companyId: 'acme' },
      scope: new Set(),
    };
    await expect(guard(AdminGuard, ON).canActivate(contextFor(scoped))).resolves.toBe(true);
    const machine = { kind: 'machine', scope: new Set(['admin']), companyId: null };
    await expect(guard(AdminGuard, ON).canActivate(contextFor(machine))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
