import { refusalMark } from '../common/problem/refusal';
import { HttpException } from '@nestjs/common';
import type { SecurityEventActor } from './catalogue';
import { emitSecurityEvent } from './emit';

/** Requests whose refusal a more specific event already described. */
const described = new WeakSet<object>();

export function markRefusalDescribed(req: object): void {
  described.add(req);
}

interface RefusedRequest {
  method?: string;
  route?: { path?: unknown };
  user?: unknown;
}

/**
 * The reason code of a refusal: the one its throw site named
 * (common/problem/refusal.ts), else the `error` code of an OAuth-shaped body
 * when there is one, else the status. Never the message: messages are free
 * text and some name the account.
 */
export function refusalReason(exception: unknown): string {
  if (!(exception instanceof HttpException)) return 'error';
  const marked = refusalMark(exception);
  if (marked) return marked.reason;
  const body = exception.getResponse();
  const code =
    typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
  if (typeof code === 'string' && /^[a-z][a-z0-9_]{1,47}$/.test(code)) return code;
  return `http_${exception.getStatus()}`;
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
 * A request that was refused by a rule and not by its own handler: 403 is a
 * policy refusal (a guard, a scope, a role), 429 a rate-limit hit. Called by
 * the exception filter, the one place every refusal passes.
 */
export function reportHttpRefusal(req: RefusedRequest, exception: HttpException): void {
  const status = exception.getStatus();
  if ((status !== 403 && status !== 429) || described.has(req)) return;
  const route = routeTemplate(req);
  const actor = actorOf(req.user);
  if (status === 429) {
    emitSecurityEvent({ event: 'rate_limit.hit', bucket: route, reason: 'rate_limited', actor });
    return;
  }
  emitSecurityEvent({
    event: 'policy.refused',
    route,
    reason: refusalReason(exception),
    actor,
    subjectUserId: actor.userId ?? null,
    clientId: actor.clientId ?? null,
  });
}
