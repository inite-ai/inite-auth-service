import { Injectable, ExecutionContext } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { AuthenticatedUser } from '../authenticated-user';
import { assertTokenAcceptedHere } from '../token-use';

/**
 * A bearer token that is a sign-in at this server: Auth's own first-party
 * token, or an access token at a route that says it takes one (token-use.ts).
 * A machine (client_credentials) token is admitted only by a subclass that
 * sets `acceptsMachines`; nothing built on this guard takes one by default.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  protected readonly acceptsMachines: boolean = false;

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!(await super.canActivate(context))) return false;
    const user = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>().user;
    assertTokenAcceptedHere(context, user, { machines: this.acceptsMachines });
    return true;
  }
}
