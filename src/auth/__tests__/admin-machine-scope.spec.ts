import { ExecutionContext } from '@nestjs/common';
import { AdminGuard } from '../guards/admin.guard';
import { resolveAdminScope } from '../../admin/admin-scope';

/**
 * Coverage for the M2M admin path:
 *   - JwtStrategy emits `kind: 'machine'` for tokens without userId.
 *   - AdminGuard admits machine principals whose scope contains 'admin'.
 *   - resolveAdminScope maps machine principals to superadmin or scoped.
 *
 * We don't construct a real JwtStrategy here (it needs ConfigService +
 * AuthService) — we exercise the contract by feeding the same shape
 * JwtStrategy.validate() produces.
 */

function mockContext(user: unknown): ExecutionContext {
  const req = { user, headers: {}, isAuthenticated: () => true };
  return {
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

  it('admits machine principal with admin scope', async () => {
    const ctx = mockContext({
      kind: 'machine',
      sub: 'inite-auth-admin-tools',
      scope: new Set(['admin']),
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('rejects machine principal without admin scope', async () => {
    const ctx = mockContext({
      kind: 'machine',
      sub: 'some-other-client',
      scope: new Set(['profile', 'email']),
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(/Admin scope required/);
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
  it.each([{ isAdmin: true }, { roles: ['admin'] }])(
    'rejects a user admin of no company who is not a superadmin: %j',
    async (metadata) => {
      const ctx = mockContext({ kind: 'user', userId: 'u1', metadata });
      await expect(guard.canActivate(ctx)).rejects.toThrow(/Admin access required/);
    },
  );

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
  it('treats machine + admin scope + companyId as scoped', () => {
    const scope = resolveAdminScope({
      kind: 'machine',
      scope: new Set(['admin']),
      companyId: 'co_123',
    });
    expect(scope).toEqual({ kind: 'scoped', companyId: 'co_123' });
  });

  it('treats machine + admin scope without companyId as superadmin', () => {
    const scope = resolveAdminScope({
      kind: 'machine',
      scope: new Set(['admin']),
    });
    expect(scope).toEqual({ kind: 'superadmin' });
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
