import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { JwtAuthGuard } from './jwt-auth.guard';
import type {
  AuthenticatedUser,
  MachinePrincipal,
  UserPrincipal,
} from '../authenticated-user';
import { resolveAdminScope } from '../../admin/admin-scope';

/**
 * Admit two distinct principals to admin endpoints:
 *
 *   1. **User** whose own row (`users.metadata`, read from the database on
 *      every request, never from the token) says `isAdmin` or carries the
 *      `admin` / `superadmin` role. Path used by the admin UI in browser.
 *      A role in an organisation (a membership, the token's `roles` or
 *      `org_role`) is never read here: owning or administering an
 *      organisation is not administering this server.
 *
 *   2. **Machine** (M2M token via `client_credentials`) whose JWT
 *      `scope` claim contains `'admin'`. Path used by `@inite/auth-admin`
 *      tools, automation, MCP integrations.
 *
 * The principal kind is set by JwtStrategy.validate(): `kind: 'user'`
 * or `kind: 'machine'`. resolveAdminScope() reads the same shapes to
 * derive the tenant filter for downstream queries.
 */
@Injectable()
export class AdminGuard extends JwtAuthGuard implements CanActivate {
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const isAuthenticated = await super.canActivate(context);
    if (!isAuthenticated) {
      return false;
    }

    const request = context
      .switchToHttp()
      .getRequest<{ user?: AuthenticatedUser }>();
    const user = request.user;

    if (user?.kind === 'machine') {
      this.assertMachineAdmin(user);
    } else if (!this.isUserAdmin(user)) {
      throw new ForbiddenException('Admin access required');
    }

    // Fail closed: the flag or the scope alone opens nothing. The principal
    // must resolve to a scope, the platform's or one company's, and every
    // handler behind this guard filters by that same answer.
    if (!user || !resolveAdminScope(user)) {
      throw new ForbiddenException('Admin access required');
    }

    return true;
  }

  private assertMachineAdmin(user: MachinePrincipal): boolean {
    const scope = user.scope instanceof Set ? user.scope : new Set<string>();
    if (!scope.has('admin')) {
      throw new ForbiddenException('Admin scope required');
    }
    return true;
  }

  private isUserAdmin(user: UserPrincipal | undefined): boolean {
    const metadata = user?.metadata;
    if (!metadata) {
      return false;
    }
    const roles = Array.isArray(metadata.roles) ? metadata.roles : [];
    return (
      metadata.isAdmin === true ||
      roles.includes('admin') ||
      roles.includes('superadmin')
    );
  }
}





