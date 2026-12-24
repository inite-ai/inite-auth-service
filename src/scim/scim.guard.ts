import { PrismaService } from '../prisma/prisma.service';
import { mayHoldOperatorScopes } from '../oauth/operator-client';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SettingsService } from '../common/settings/settings.service';

/**
 * Guards the SCIM 2.0 surface. Three gates:
 *   1. `SCIM_ENABLED` — when off, the whole API 404s (no probing a disabled
 *      feature).
 *   2. Machine principal only — SCIM is machine-to-machine (client_credentials).
 *   3. Scope by HTTP method — reads need `scim:read`, mutations need
 *      `scim:write` (write implies read); an `admin`-scoped token satisfies both.
 */
interface ScimCaller {
  kind?: string;
  clientId?: string | null;
  scope?: unknown;
  dynamicClient?: boolean;
  delegated?: boolean;
}

@Injectable()
export class ScimGuard extends JwtAuthGuard implements CanActivate {
  /** A machine door: the one kind of guard a client_credentials token passes. */
  protected override readonly acceptsMachines = true;

  constructor(
    private readonly settings: SettingsService,
    private readonly prisma: PrismaService,
  ) {
    super();
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.settings.flag('SCIM_ENABLED')) {
      throw new NotFoundException('SCIM API is not enabled');
    }
    if (!(await super.canActivate(context))) return false;

    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: ScimCaller }>();
    const user = request.user;
    this.assertProvisionedService(user);

    await this.assertMarkedClient(user?.clientId);

    const scope = user?.scope instanceof Set ? user.scope : new Set<string>();
    const isRead = request.method === 'GET' || request.method === 'HEAD';
    // The catch-all `admin` is a person's scope: it opens nothing here.
    const ok = scope.has('scim:write')
      || (isRead && scope.has('scim:read'));
    if (!ok) {
      throw new ForbiddenException(
        `${isRead ? 'scim:read' : 'scim:write'} scope required`,
      );
    }
    return true;
  }

  /**
   * A machine token of a provisioned service only: never a person's, never a
   * self-registered client's, never one exchanged from somebody else's
   * (admin-scope.ts keeps the same rule).
   */
  private assertProvisionedService(user: ScimCaller | undefined): void {
    if (user?.kind !== 'machine') {
      throw new ForbiddenException('SCIM requires a machine (client_credentials) token');
    }
    if (user.dynamicClient === true || user.delegated === true) {
      throw new ForbiddenException('SCIM requires a provisioned service client');
    }
  }

  /**
   * The client row, read on every request: active and marked as a machine
   * that may hold operator scopes (oauth/operator-client.ts). A scope string
   * on a token is not enough to provision this server's users.
   */
  private async assertMarkedClient(clientId: string | null | undefined): Promise<void> {
    const client = clientId
      ? await this.prisma.oAuthClient.findUnique({
          where: { clientId },
          select: { clientId: true, active: true, suspendedAt: true, firstParty: true, machineOperator: true },
        })
      : null;
    if (!client?.active || client.suspendedAt || !mayHoldOperatorScopes(client)) {
      throw new ForbiddenException('SCIM requires a client marked for provisioning');
    }
  }
}
