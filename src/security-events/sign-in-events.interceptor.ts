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
import { emitSecurityEvent } from './emit';
import { markRefusalDescribed, refusalReason } from './http-refusal';
import { emailRef } from './scrub';
import { SIGN_IN_ROUTES, type SignInRoute } from './sign-in-doors';

const field = (source: unknown, key: string): string | null => {
  const value = (source as Record<string, unknown> | undefined)?.[key];
  return typeof value === 'string' && value ? value : null;
};

/** The client the sign-in is for, when the request says. */
const clientOf = (req: Request): string | null =>
  field(req.body, 'clientId') ?? field(req.body, 'client_id') ?? field(req.query, 'client_id');

/**
 * Sign-in success and refusal, for every door, in one place.
 *
 * Success is read from the session: every path that lets a person in stamps
 * `authAt` on it (auth/session/session-cutoff.ts), so a handler that returns
 * with a new stamp signed somebody in, and one that returns without it (a
 * second factor still to come) did not. Refusal is a 4xx thrown by the
 * handler. The address that was tried is recorded as a hash and a domain.
 *
 * A refusal a guard makes before the handler runs (a rate limit) does not
 * pass here; the exception filter records it (http-refusal.ts).
 */
@Injectable()
export class SignInEventsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const route = SIGN_IN_ROUTES[`${context.getClass().name}.${context.getHandler().name}`];
    if (!route) return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const stampBefore = req.session?.authAt;
    return next.handle().pipe(
      tap({
        next: () => this.succeeded(req, route, stampBefore),
        error: (error: unknown) => this.refused(req, route, error),
      }),
    );
  }

  private succeeded(req: Request, route: SignInRoute, stampBefore: number | undefined): void {
    const session = req.session;
    const bound =
      Boolean(session?.userId) && session?.authAt !== undefined && session.authAt !== stampBefore;
    if (!bound && !route.sessionless) return;
    const userId = bound ? (session?.userId ?? null) : null;
    emitSecurityEvent({
      event: 'signin.succeeded',
      door: route.door,
      subjectUserId: userId,
      actor: userId ? { kind: 'person', userId } : undefined,
      clientId: clientOf(req),
      details: { amr: session?.amr, provider: this.provider(req) },
    });
  }

  private refused(req: Request, route: SignInRoute, error: unknown): void {
    if (!(error instanceof HttpException)) return;
    const status = error.getStatus();
    if (status < 400 || status >= 500) return;
    markRefusalDescribed(req);
    emitSecurityEvent({
      event: 'signin.refused',
      door: route.door,
      reason: refusalReason(error),
      clientId: clientOf(req),
      details: { ...emailRef(field(req.body, 'email')), provider: this.provider(req) },
    });
  }

  /** The federation provider or SAML connection, when the route names one. */
  private provider(req: Request): string | undefined {
    const named = field(req.params, 'provider') ?? field(req.params, 'slug');
    return named && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(named) ? named : undefined;
  }
}
