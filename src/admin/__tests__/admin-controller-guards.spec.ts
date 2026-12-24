import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AdminAuditController } from '../admin-audit.controller';
import { AdminClientsController } from '../admin-clients.controller';
import { AdminController } from '../admin.controller';
import { SuperadminGuard } from '../../auth/guards/superadmin.guard';
import { AdminGuard } from '../../auth/guards/admin.guard';

/**
 * Users and OAuth clients are platform-wide rows. A company-scoped admin
 * passing AdminGuard used to reach them all: PUT users/:id/roles with
 * ["superadmin"] on itself, or a new untenanted client with the `admin`
 * scope. Every such route must carry SuperadminGuard; only the
 * tenant-scoped audit log may stay on AdminGuard alone.
 */
describe('AdminController guard wiring', () => {
  // The users, the OAuth clients and the audit log are three controllers
  // under /v1/admin; the rule is about all of their handlers together.
  const CONTROLLERS = [AdminController, AdminClientsController, AdminAuditController];
  const proto = Object.assign(
    {},
    ...CONTROLLERS.map((c) =>
      Object.fromEntries(
        Object.getOwnPropertyNames(c.prototype).map((n) => [n, (c.prototype as never)[n]]),
      ),
    ),
  ) as Record<string, unknown>;
  const guardsOf = (method: string): unknown[] =>
    (Reflect.getMetadata(GUARDS_METADATA, proto[method] as object) as unknown[]) ?? [];

  const superadminOnly = [
    'getStats',
    'getAllUsers',
    'getUserById',
    'updateUser',
    'updateUserRoles',
    'deleteUser',
    'revokeUserSessions',
    'getAllOAuthClients',
    'getOAuthClientById',
    'createOAuthClient',
    'updateOAuthClient',
    'rotateClientSecret',
    'deleteOAuthClient',
  ];

  it.each(superadminOnly)('%s requires SuperadminGuard', (method) => {
    expect(typeof proto[method]).toBe('function');
    expect(guardsOf(method)).toContain(SuperadminGuard);
  });

  it('every route handler is either superadmin-only or the scoped audit log', () => {
    const handlers = Object.keys(proto).filter(
      (n) => n !== 'constructor' && !n.startsWith('build') &&
        Reflect.getMetadata('path', proto[n] as object) !== undefined,
    );
    expect(handlers).toHaveLength(15);
    const scoped = handlers.filter((n) => !superadminOnly.includes(n)).sort();
    expect(scoped).toEqual(['exportAuditLog', 'getAuditLog']);
  });

  it.each(CONTROLLERS)('the class still requires AdminGuard: %p', (controller) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toContain(AdminGuard);
  });

  it('the audit log is the only controller without SuperadminGuard on a handler', () => {
    const audit = AdminAuditController.prototype as unknown as Record<string, object>;
    for (const handler of ['getAuditLog', 'exportAuditLog']) {
      expect(Reflect.getMetadata(GUARDS_METADATA, audit[handler]!) ?? []).not.toContain(SuperadminGuard);
    }
  });
});
