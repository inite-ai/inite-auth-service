import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RbacService } from './rbac.service';
import { REQUIRE_PERMISSIONS_KEY } from './require-permissions.decorator';
import { hasPermission } from './permissions';
import { resolveAdminScope } from '../admin/admin-scope';
import { SettingsService } from '../common/settings/settings.service';
import { operatorNeedsPasskey } from '../auth/operator-assurance';

/**
 * Enforces @RequirePermissions on a route. After JWT auth:
 *   - superadmin (and admin-scoped machine tokens) bypass RBAC — a person
 *     only as an operator in effect: under OPERATOR_REQUIRES_PASSKEY, one
 *     without a recent passkey sign-in is checked like any other member
 *     (auth/operator-assurance.ts);
 *   - otherwise resolve the org context (route :orgId → X-Org-Id header →
 *     token org_id claim) and check the user's effective permissions.
 */
@Injectable()
export class OrgRbacGuard extends JwtAuthGuard implements CanActivate {
  // Property injection keeps the two-argument constructor; without settings
  // the passkey rule is off.
  @Optional() @Inject(SettingsService) private readonly settings?: SettingsService;

  constructor(
    private readonly reflector: Reflector,
    private readonly rbac: RbacService,
  ) {
    super();
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const authed = await super.canActivate(context);
    if (!authed) return false;

    const required =
      this.reflector.getAllAndOverride<string[]>(REQUIRE_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    if (required.length === 0) return true;

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    const scope = resolveAdminScope(user);
    if (scope?.kind === 'superadmin' && !this.heldBack(user)) return true;
    // Organisation RBAC is about a person's membership: a machine has none.
    if (user?.kind !== 'user') throw new ForbiddenException('insufficient scope');

    const orgId = this.resolveOrgId(request, user);
    if (!orgId) throw new ForbiddenException('organization context required');
    const granted = await this.rbac.resolvePermissions(user.userId, orgId);
    if (!required.every((p) => hasPermission(granted, p))) {
      throw new ForbiddenException('insufficient permissions');
    }
    return true;
  }

  /** A person who is an operator by their row but has no recent passkey sign-in. */
  private heldBack(user: { kind?: string; metadata?: unknown; passkeyAt?: Date | null }): boolean {
    if (user.kind !== 'user') return false;
    return operatorNeedsPasskey(this.settings, user, { passkeyAt: user.passkeyAt });
  }

  private resolveOrgId(
    request: {
      params?: Record<string, string | undefined>;
      headers?: Record<string, string | undefined>;
    },
    user: { org_id?: string } | undefined,
  ): string | null {
    return request.params?.orgId ?? request.headers?.['x-org-id'] ?? user?.org_id ?? null;
  }
}
