import { ExecutionContext } from '@nestjs/common';
import { AdminGuard } from '../guards/admin.guard';
import { resolveAdminScope } from '../../admin/admin-scope';

/**
 * There is no machine operator:
 *   - AdminGuard refuses a machine principal whatever its scope says.
 *   - resolveAdminScope maps no machine principal to any admin scope.
 *
 * We don't construct a real JwtStrategy here (it needs ConfigService +
 * AuthService) — we exercise the contract by feeding the same shape
 * JwtStrategy.validate() produces.
 */

function mockContext(user: unknown): ExecutionContext {
  const req = { user, headers: {}, isAuthenticated: () => true };
  return {
    getHandler: () => () => undefined,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('AdminGuard — M2M admin scope', () => {
  let guard: AdminGuard;

  beforeEach(() => {
    guard = new AdminGuard();
    // Skip the JwtAuthGuard.canActivate() chain — it requires passport
    // wiring. The unit under test is the post-auth admin check.
    jest
      .spyOn(Object.getPrototypeOf(Object.getPrototypeOf(guard)), 'canActivate')
      .mockResolvedValue(true);
  });

  it.each([[null], ['acme']])(
    'rejects a machine principal with the admin scope (companyId %s)',
    async (companyId) => {
      const ctx = mockContext({
        kind: 'machine',
        sub: 'inite-auth-admin-tools',
        clientId: 'inite-auth-admin-tools',
        companyId,
        scope: new Set(['admin', 'scim:write']),
      });
      await expect(guard.canActivate(ctx)).rejects.toThrow(/Admin access required/);
    },
  );

  it('rejects machine principal without admin scope', async () => {
    const ctx = mockContext({
      kind: 'machine',
      sub: 'some-other-client',
      scope: new Set(['profile', 'email']),
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(/Admin access required/);
  });

  it('admits a company-scoped user admin (isAdmin + companyId)', async () => {
    const ctx = mockContext({
      kind: 'user',
      userId: 'u1',
      metadata: { isAdmin: true, companyId: 'acme' },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('admits a platform operator (roles=[admin, superadmin])', async () => {
    const ctx = mockContext({
      kind: 'user',
      userId: 'u1',
      metadata: { roles: ['admin', 'superadmin'] },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  // Fail closed: `admin` with neither a company nor the superadmin signal
  // used to pass here and be read as superadmin downstream.
  it.each([
    { isAdmin: true },
    { roles: ['admin'] },
    { roles: ['admin'], isSuperadmin: true },
    { isAdmin: true, isSuperadmin: true, companyId: '' },
  ])('refuses %j, an admin with neither the role nor a company, and says why', async (metadata) => {
    const ctx = mockContext({ kind: 'user', userId: 'u1', metadata });
    await expect(guard.canActivate(ctx)).rejects.toThrow(/no company and no superadmin role/);
  });

  it('the isSuperadmin flag alone is not an admin of anything', async () => {
    const ctx = mockContext({ kind: 'user', userId: 'u1', metadata: { isSuperadmin: true } });
    await expect(guard.canActivate(ctx)).rejects.toThrow(/Admin access required/);
  });

  it('admits the explicit superadmin role, with or without an admin mark', async () => {
    for (const metadata of [{ roles: ['superadmin'] }, { roles: ['user', 'admin', 'superadmin'], isAdmin: true }]) {
      const ctx = mockContext({ kind: 'user', userId: 'u1', metadata });
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
    }
  });

  it('rejects the admin scope on a self-registered client or an exchanged token', async () => {
    for (const extra of [{ dynamicClient: true }, { delegated: true }]) {
      const ctx = mockContext({
        kind: 'machine',
        sub: 'dcr_x',
        clientId: 'dcr_x',
        audience: null,
        companyId: null,
        scope: new Set(['admin']),
        ...extra,
      });
      await expect(guard.canActivate(ctx)).rejects.toThrow(/Admin access required/);
    }
  });

  it('rejects user principal with no admin claim', async () => {
    const ctx = mockContext({
      kind: 'user',
      userId: 'u1',
      metadata: { roles: ['viewer'] },
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(/Admin access required/);
  });
});

describe('resolveAdminScope — machine principals', () => {
  it('machine + admin scope + companyId is no admin scope', () => {
    const scope = resolveAdminScope({
      kind: 'machine',
      scope: new Set(['admin']),
      companyId: 'co_123',
    });
    expect(scope).toBeNull();
  });

  it('machine + admin scope without companyId is no admin scope, least of all the platform', () => {
    const scope = resolveAdminScope({
      kind: 'machine',
      scope: new Set(['admin']),
    });
    expect(scope).toBeNull();
  });

  it('returns null for machine without admin scope', () => {
    const scope = resolveAdminScope({
      kind: 'machine',
      scope: new Set(['profile']),
    });
    expect(scope).toBeNull();
  });

  it('user superadmin still works', () => {
    const scope = resolveAdminScope({
      kind: 'user',
      metadata: { roles: ['superadmin'] },
    });
    expect(scope).toEqual({ kind: 'superadmin' });
  });
});
