import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Optional,
} from '@nestjs/common';
import { JwtAuthGuard } from './jwt-auth.guard';
import type {
  AuthenticatedUser,
  MachinePrincipal,
  UserPrincipal,
} from '../authenticated-user';
import { resolveAdminScope } from '../../admin/admin-scope';
import { SettingsService } from '../../common/settings/settings.service';
import {
  operatorNeedsPasskey,
  passkeyMaxAgeSeconds,
  PASSKEY_STEP_UP_REQUIRED,
} from '../operator-assurance';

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
 * With OPERATOR_REQUIRES_PASSKEY on, a person who is a platform operator is
 * admitted only on a token that states a recent passkey ceremony
 * (operator-assurance.ts); otherwise the answer is 403
 * `passkey_step_up_required`, which the admin page turns into a passkey
 * prompt. A machine token has no person to ask and is unchanged.
 *
 * The principal kind is set by JwtStrategy.validate(): `kind: 'user'`
 * or `kind: 'machine'`. resolveAdminScope() reads the same shapes to
 * derive the tenant filter for downstream queries.
 */
@Injectable()
export class AdminGuard extends JwtAuthGuard implements CanActivate {
  // Property injection: SuperadminGuard and the unit fixtures construct this
  // guard without arguments. Without settings the passkey rule is off.
  @Optional() @Inject(SettingsService) protected readonly settings?: SettingsService;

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

    if (user.kind === 'user') this.assertOperatorPasskey(context, user);

    return true;
  }

  /** RFC 9470 shape, as a 403: the session stands, only its strength is short. */
  private assertOperatorPasskey(context: ExecutionContext, user: UserPrincipal): void {
    const settings = this.settings;
    if (!settings || !operatorNeedsPasskey(settings, user, { passkeyAt: user.passkeyAt })) return;
    const maxAge = passkeyMaxAgeSeconds(settings);
    context
      .switchToHttp()
      .getResponse<{ setHeader?: (name: string, value: string) => void }>()
      .setHeader?.(
        'WWW-Authenticate',
        `Bearer error="insufficient_user_authentication", acr_values="phr", max_age=${maxAge}`,
      );
    throw new ForbiddenException({
      error: PASSKEY_STEP_UP_REQUIRED,
      message: 'Operator access needs a recent passkey sign-in',
      error_description: 'Operator access needs a recent passkey sign-in',
      acr_values: 'phr',
      max_age: maxAge,
    });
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





