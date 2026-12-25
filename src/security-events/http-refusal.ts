import { HttpException } from '@nestjs/common';
import type { SecurityEventActor } from './catalogue';
import { emitSecurityEvent } from './emit';
import { currentAttempt, noteAttempt } from './attempt';
import { ATTEMPT_ROUTE_DOORS } from './attempt-routes';
import { reasonOfRefusal } from './reasons';

/** Requests whose refusal a more specific event already described. */
const described = new WeakSet<object>();

export function markRefusalDescribed(req: object): void {
  described.add(req);
}

interface RefusedRequest {
  method?: string;
  route?: { path?: unknown };
  user?: unknown;
  body?: unknown;
  session?: { userId?: unknown } | null;
}

/** The address a refused request named, noted for its event: a guard refuses before any handler could. */
function noteIdentifier(req: RefusedRequest): void {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  if (typeof email === 'string' && !currentAttempt()?.email) noteAttempt({ email });
}

/** The route as the controller declares it (`/v1/admin/users/:userId`), never the URL that was sent. */
export function routeTemplate(req: RefusedRequest): string {
  const path = typeof req.route?.path === 'string' ? req.route.path : 'unmatched';
  return `${req.method ?? 'GET'} ${path}`;
}

function actorOf(user: unknown): SecurityEventActor {
  const principal = (user ?? {}) as { kind?: string; userId?: unknown; clientId?: unknown };
  const clientId = typeof principal.clientId === 'string' ? principal.clientId : null;
  if (typeof principal.userId === 'string')
    return { kind: 'person', userId: principal.userId, clientId };
  if (principal.kind === 'machine') return { kind: 'machine', clientId };
  return { kind: 'anonymous' };
}

/**
 * Who a limit refused. The per-address limit answers before any guard has
 * read the token, so a browser signed in to the hosted pages is known by its
 * session only: the account is the actor, so that its own refusals can be
 * counted (security-bursts.store.ts `limitHits`).
 */
function limitedActor(req: RefusedRequest): SecurityEventActor {
  const actor = actorOf(req.user);
  const sessionUserId = req.session?.userId;
  if (actor.kind !== 'anonymous' || typeof sessionUserId !== 'string') return actor;
  return { kind: 'person', userId: sessionUserId };
}

/**
 * A request that was refused by a rule and not by its own handler: 403 is a
 * policy refusal (a guard, a scope, a role), 429 a rate-limit hit, which also
 * says at which door and against which identifier (as a keyed hash). Called by
 * the exception filter, the one place every refusal passes.
 */
export function reportHttpRefusal(req: RefusedRequest, exception: HttpException): void {
  const status = exception.getStatus();
  if ((status !== 403 && status !== 429) || described.has(req)) return;
  const route = routeTemplate(req);
  const actor = actorOf(req.user);
  if (status === 429) {
    noteIdentifier(req);
    emitSecurityEvent({
      event: 'rate_limit.hit',
      bucket: route,
      door: ATTEMPT_ROUTE_DOORS[route],
      reason: reasonOfRefusal(exception),
      actor: limitedActor(req),
    });
    return;
  }
  emitSecurityEvent({
    event: 'policy.refused',
    route,
    reason: reasonOfRefusal(exception),
    actor,
    subjectUserId: actor.userId ?? null,
    clientId: actor.clientId ?? null,
  });
}
