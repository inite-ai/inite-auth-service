import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Optional,
} from '@nestjs/common';
import { JwtAuthGuard } from './jwt-auth.guard';
import { attachPrincipal } from '../../access/principal';
import type { AuthenticatedUser, UserPrincipal } from '../authenticated-user';
import { adminTier, resolveAdminScope } from '../../admin/admin-scope';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../prisma/prisma.service';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { admitMachineOperator } from '../../admin/machine-operator-admission';
import {
  operatorNeedsPasskey,
  passkeyMaxAgeSeconds,
  PASSKEY_STEP_UP_REQUIRED,
} from '../operator-assurance';

/** Said to an account that is marked an admin and still has no scope, so it is not a riddle. */
const NO_SCOPE =
  'This admin account has no company and no superadmin role, so it has no access here. ' +
  'A superadmin can give it either one.';

/**
 * Admits a **person** to the admin endpoints: one whose own
 * row (`users.metadata`, read from the database on every request, never from
 * the token) carries the `superadmin` role, or marks the admin of one
 * company (`isAdmin` or the `admin` role, with a `companyId`), on Auth's own
 * first-party token (token-use.ts). An admin with neither is refused and
 * told why.
 *
 * A role in an organisation (a membership, the token's `roles` or
 * `org_role`) is never read here: owning or administering an organisation
 * is not administering this server.
 *
 * A machine (client_credentials token) is admitted only as an explicit
 * machine operator (admin/machine-operator.ts): a first-party client that
 * carries the `machineOperator` mark, on a route that names the granular
 * scope it needs, with the call written to the audit log. The catch-all
 * `admin` scope opens nothing for a machine, and no route that changes a
 * setting, a role or a client names a machine scope.
 *
 * With OPERATOR_REQUIRES_PASSKEY on, an operator is admitted only on a token
 * that states a recent passkey ceremony (operator-assurance.ts); otherwise
 * the answer is 403 `passkey_step_up_required`, which the admin page turns
 * into a passkey prompt.
 */
@Injectable()
export class AdminGuard extends JwtAuthGuard implements CanActivate {
  // Property injection: SuperadminGuard and the unit fixtures construct this
  // guard without arguments. Without settings the passkey rule is off.
  @Optional() @Inject(SettingsService) protected readonly settings?: SettingsService;
  @Optional() @Inject(PrismaService) private readonly prisma?: PrismaService;
  @Optional() @Inject(OAuthAuditService) private readonly audit?: OAuthAuditService;

  /** Past the bearer check only; admitted or refused below, by the client row. */
  protected override readonly acceptsMachines = true;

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
      // SuperadminGuard runs this method through super: admit (and audit) once.
      if (!user.operatorClient) {
        await admitMachineOperator(context, user, { prisma: this.prisma, audit: this.audit });
      }
    } else if (!this.isUserAdmin(user)) {
      throw new ForbiddenException('Admin access required');
    }

    // Fail closed: the flag or the scope alone opens nothing. The principal
    // must resolve to a scope, the platform's or one company's, and every
    // handler behind this guard filters by that same answer.
    if (!user || !resolveAdminScope(user)) {
      throw new ForbiddenException(
        user?.kind === 'user' && adminTier(user.metadata) === 'unscoped'
          ? NO_SCOPE
          : 'Admin access required',
      );
    }

    if (user.kind === 'user') this.assertOperatorPasskey(context, user);

    // Again, now that a machine operator's client row has been read.
    attachPrincipal(request);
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
