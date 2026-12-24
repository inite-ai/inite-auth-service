import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { METRICS_SCOPE } from '../oauth/oauth-scopes.registry';

const FORWARDED_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded', 'cf-connecting-ip'];

/** True when a reverse proxy (Traefik, Cloudflare) handed us the request. */
export function cameThroughProxy(req: Pick<Request, 'headers'>): boolean {
  return FORWARDED_HEADERS.some((h) => req.headers[h] !== undefined);
}

/**
 * Who may scrape `GET /metrics`: a machine that proves it.
 *
 * The scraper presents a client_credentials token that holds `metrics:read`.
 * That scope is issued only to a first-party client an operator marked as a
 * machine operator (oauth/operator-client.ts), never to a self-registered
 * client and never in a person's token (oauth/admin-scopes.ts). Prometheus
 * and Alloy fetch such a token themselves (`oauth2` block of the scrape job).
 *
 * The token is the whole check: the client row is not read, so a scrape
 * still answers while the database is down, which is when it matters. A
 * client that loses the scope or the mark is out when its token expires
 * (JWT_M2M_ACCESS_TOKEN_EXPIRY).
 *
 * A request that came through the reverse proxy is still answered 404
 * before anything else, as if the route did not exist: the scrape is made on
 * the container network, and the proxy does not route this path.
 */
@Injectable()
export class MetricsScrapeGuard extends JwtAuthGuard implements CanActivate {
  /** A machine door: the one kind of guard a client_credentials token passes. */
  protected override readonly acceptsMachines = true;

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    if (cameThroughProxy(request)) throw new NotFoundException();
    if (!(await super.canActivate(context))) return false;

    const user = request.user;
    if (user?.kind !== 'machine' || user.dynamicClient === true || user.delegated === true) {
      throw new ForbiddenException('metrics need a provisioned service client');
    }
    if (!(user.scope instanceof Set) || !user.scope.has(METRICS_SCOPE)) {
      throw new ForbiddenException(`${METRICS_SCOPE} scope required`);
    }
    return true;
  }
}
