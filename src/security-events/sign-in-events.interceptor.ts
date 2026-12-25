import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { currentAttempt, noteAttempt } from './attempt';
import { ATTEMPT_ROUTES, type AttemptRoute } from './attempt-routes';
import type { SecurityEvent, SecurityEventName } from './catalogue';
import { emitSecurityEvent } from './emit';
import { markRefusalDescribed } from './http-refusal';
import { reasonAtCredentialDoor } from './reasons';

const field = (source: unknown, key: string): string | null => {
  const value = (source as Record<string, unknown> | undefined)?.[key];
  return typeof value === 'string' && value ? value : null;
};

/** The client the attempt is for, when the request says. */
const clientOf = (req: Request): string | null =>
  field(req.body, 'clientId') ?? field(req.body, 'client_id') ?? field(req.query, 'client_id');

/** The person a bearer token or a browser session already says the caller is. */
const callerOf = (req: Request): string | null =>
  field(req.user, 'userId') ?? field(req.user, 'id') ?? field(req.session, 'userId');

/**
 * One event per attempt on a credential, for every door, in one place
 * (attempt-routes.ts lists the handlers).
 *
 * The identifier the request names (`email`, or a wallet `address`) is noted
 * before the handler runs, so the event of a refusal says against which
 * mailbox it was, as a keyed hash and a domain; the handler adds the account
 * the identifier resolves to and, where its answer is the same for
 * everybody, why it did nothing (attempt.ts).
 *
 * A sign-in's success is read from the session: every path that lets a
 * person in stamps `authAt` on it (auth/session/session-cutoff.ts), so a
 * handler that returns with a new stamp signed somebody in, and one that
 * returns without it (a second factor still to come) did not. A refusal is
 * a 4xx thrown by the handler, or a noted reason.
 *
 * When a more specific refusal was already written for this request (a
 * sign-up limit, a wrong verification code), the door's own is not: one
 * request, one row about its attempt. A refusal a guard makes before the
 * handler runs (a rate limit) does not pass here; the exception filter
 * records it (http-refusal.ts).
 */
@Injectable()
export class SignInEventsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const route = ATTEMPT_ROUTES[`${context.getClass().name}.${context.getHandler().name}`];
    if (!route) return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    noteAttempt({ email: field(req.body, 'email'), wallet: field(req.body, 'address') });
    const stampBefore = req.session?.authAt;
    const caller = callerOf(req);
    return next.handle().pipe(
      tap({
        next: () => this.returned(req, route, { stampBefore, caller }),
        error: (error: unknown) => this.threw(req, route, { error, caller }),
      }),
    );
  }

  private returned(
    req: Request,
    route: AttemptRoute,
    before: { stampBefore: number | undefined; caller: string | null },
  ): void {
    const silent = currentAttempt()?.reason;
    if (silent) {
      this.refused(req, route, { reason: silent, caller: before.caller });
      return;
    }
    if (route.signIn) {
      this.signedIn(req, route, before.stampBefore);
    } else if (route.ok) {
      this.write(route.ok, { req, route }, { userId: before.caller });
    }
  }

  private signedIn(req: Request, route: AttemptRoute, stampBefore: number | undefined): void {
    const session = req.session;
    const bound =
      Boolean(session?.userId) && session?.authAt !== undefined && session.authAt !== stampBefore;
    if (!bound && !route.sessionless) return;
    const userId = bound ? (session?.userId ?? null) : null;
    this.write('signin.succeeded', { req, route }, { userId, amr: session?.amr });
  }

  private threw(
    req: Request,
    route: AttemptRoute,
    thrown: { error: unknown; caller: string | null },
  ): void {
    if (!(thrown.error instanceof HttpException)) return;
    const status = thrown.error.getStatus();
    if (status < 400 || status >= 500) return;
    markRefusalDescribed(req);
    const reason = currentAttempt()?.reason ?? reasonAtCredentialDoor(thrown.error);
    this.refused(req, route, { reason, caller: thrown.caller });
  }

  private refused(
    req: Request,
    route: AttemptRoute,
    why: { reason: string; caller: string | null },
  ): void {
    if (currentAttempt()?.refusalRecorded) return;
    const event = route.signIn ? 'signin.refused' : route.refused;
    if (event) this.write(event, { req, route }, { userId: why.caller, reason: why.reason });
  }

  private write(
    event: SecurityEventName,
    { req, route }: { req: Request; route: AttemptRoute },
    about: { userId?: string | null; reason?: string; amr?: string[] },
  ): void {
    const userId = about.userId ?? null;
    // The table says which event a route writes; the catalogue's own types
    // are checked where an event is written by name.
    emitSecurityEvent({
      event,
      door: route.door,
      kind: route.kind,
      reason: about.reason,
      // Absent: the account the handler noted (security-event-record.ts).
      subjectUserId: userId ?? undefined,
      actor: userId ? { kind: 'person', userId } : undefined,
      clientId: clientOf(req),
      details: {
        amr: about.amr,
        provider: this.provider(req),
        action: route.action,
        scope: route.scope,
      },
    } as unknown as SecurityEvent);
  }

  /** The federation provider or SAML connection, when the route names one. */
  private provider(req: Request): string | undefined {
    const named = field(req.params, 'provider') ?? field(req.params, 'slug');
    return named && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(named) ? named : undefined;
  }
}
