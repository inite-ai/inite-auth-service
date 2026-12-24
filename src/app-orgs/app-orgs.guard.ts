import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { tokenClientId } from '../customer-lane/storefront-orgs.guard';
import { APP_ORGS_SCOPE, type AppOrgsCaller } from './app-orgs';
import { insufficientScope } from '../auth/insufficient-scope';

const refuse = (code: string, description: string) =>
  new ForbiddenException({ error: code, error_description: description, code });

/**
 * Rule 1 of app-orgs.ts: a machine token with orgs:manage, from an active
 * client that has an orgsPrefix. The caller is the token's client_id (not
 * its audience), looked up fresh, so a client switched off or whose prefix
 * is taken out of its manifest stops at once. Sets req.appOrgsCaller.
 */
@Injectable()
export class AppOrgsGuard extends JwtAuthGuard implements CanActivate {
  /** A machine door: the one kind of guard a client_credentials token passes. */
  protected override readonly acceptsMachines = true;

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!(await super.canActivate(context))) return false;
    const req = context
      .switchToHttp()
      .getRequest<
        Request & { user?: { kind?: string; scope?: unknown }; appOrgsCaller?: AppOrgsCaller }
      >();
    if (req.user?.kind !== 'machine')
      throw insufficientScope(context, APP_ORGS_SCOPE, 'A machine (client_credentials) token is required');
    const scope = req.user.scope instanceof Set ? req.user.scope : new Set<string>();
    if (!scope.has(APP_ORGS_SCOPE))
      throw insufficientScope(context, APP_ORGS_SCOPE, `${APP_ORGS_SCOPE} scope required`);

    const clientId = tokenClientId(req.headers.authorization);
    const client = clientId
      ? await this.prisma.oAuthClient.findUnique({
          where: { clientId },
          select: { clientId: true, active: true, suspendedAt: true, orgsPrefix: true },
        })
      : null;
    if (!client?.active || client.suspendedAt || !client.orgsPrefix) {
      throw refuse('unauthorized_client', 'This client does not keep app organizations');
    }
    req.appOrgsCaller = { clientId: client.clientId, prefix: client.orgsPrefix };
    return true;
  }
}
