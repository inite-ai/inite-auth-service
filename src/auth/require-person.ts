import { UnauthorizedException } from '@nestjs/common';
import { refusal } from '../common/problem/refusal';

/**
 * The id of the person a request acts for, or 401.
 *
 * A filter built from an id that is not there is no filter: Prisma drops an
 * `undefined` key from `where`, and "this person's rows" becomes "everyone's
 * rows". So the id is proven to be a non-empty string at the door (here) and
 * once more where the query is built ({@link assertId}).
 */
export function requirePersonId(principal: unknown): string {
  const p = principal as { kind?: unknown; userId?: unknown } | null | undefined;
  // A session principal has no `kind`; a token principal must be a person's.
  if (!p || (p.kind !== undefined && p.kind !== 'user')) {
    throw refusal(new UnauthorizedException('Authentication as a person is required'), 'unauthenticated');
  }
  if (typeof p.userId !== 'string' || p.userId.length === 0) {
    throw refusal(new UnauthorizedException('Authentication as a person is required'), 'unauthenticated');
  }
  return p.userId;
}

/**
 * Service-level guard for an id that scopes a query (user, organisation,
 * client). Throws rather than let an absent value widen the filter.
 */
export function assertId(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${name} is required to scope this query`);
  }
}
