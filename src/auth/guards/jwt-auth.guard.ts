import { Injectable, ExecutionContext } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../authenticated-user';
import { assertTokenAcceptedHere } from '../token-use';
import { attachPrincipal } from '../../access/principal';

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
    const request = context.switchToHttp().getRequest<Request>();
    assertTokenAcceptedHere(context, request.user as AuthenticatedUser | undefined, {
      machines: this.acceptsMachines,
    });
    // The caller as one typed value, beside `req.user` (access/principal.ts).
    attachPrincipal(request);
    return true;
  }
}
