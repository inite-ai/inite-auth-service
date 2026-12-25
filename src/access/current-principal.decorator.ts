import { createParamDecorator, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { type PersonPrincipal, type Principal, resolvePrincipal } from './principal';

/** The caller of a request: what its guard left on it, else resolved now. */
export const principalOfRequest = (req: Request): Principal =>
  req.principal ?? resolvePrincipal(req);

const principalOf = (ctx: ExecutionContext): Principal =>
  principalOfRequest(ctx.switchToHttp().getRequest<Request>());

/** The caller as access/principal.ts resolved it; `anonymous` on a route no guard stands before. */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal => principalOf(ctx),
);

/**
 * The person calling, or 401: never a machine, never an agent, never nobody.
 * For a handler that acts for a person and filters by their id.
 */
export function requirePerson(principal: Principal | undefined): PersonPrincipal {
  if (principal?.kind !== 'person' || principal.userId.length === 0) {
    throw new UnauthorizedException('Authentication as a person is required');
  }
  return principal;
}

export const CurrentPerson = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PersonPrincipal => requirePerson(principalOf(ctx)),
);
