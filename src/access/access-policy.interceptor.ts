import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common';
import { RequestMethod, VERSION_NEUTRAL } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA, VERSION_METADATA } from '@nestjs/common/constants';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import {
  ACCESS_POLICY_MODE,
  accessPolicyMode,
  type AccessPolicyMode,
  DEFAULT_ACCESS_POLICY_MODE,
} from '../common/settings/access-policy-settings';
import { refusal } from '../common/problem/refusal';
import { SettingsService } from '../common/settings/settings.service';
import { type AccessPolicy, declaredAccess, describeAccess } from './access.decorator';
import { AccessObservationsService } from './access-observations.service';
import { evaluate, type Verdict } from './evaluate';
import { attachPrincipal, type Principal, principalLabel } from './principal';

/** The `error` of a refusal in `enforce` mode. */
export const ACCESS_POLICY_DENIED = 'access_policy_denied';
/** The `error` of the 503 when, in `enforce` mode, the comparison itself failed. */
export const ACCESS_POLICY_UNAVAILABLE = 'access_policy_unavailable';

const ERROR_LOG_EVERY_MS = 60_000;
const MAX_ERROR_KEYS = 1_000;

interface RouteAccess {
  key: string;
  policy: AccessPolicy;
  described: string;
}

type Controller = abstract new (...args: never[]) => unknown;

/** `GET /v1/admin/stats`, as access-policy.snapshot.json names the route. */
export function routeKey(controller: object, handler: object): string | undefined {
  const verb = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
  if (verb === undefined) return undefined;
  const version = Reflect.getMetadata(VERSION_METADATA, controller) as string | symbol | undefined;
  const prefix = version === undefined || version === VERSION_NEUTRAL ? '' : `/v${String(version)}`;
  const url = [
    prefix,
    Reflect.getMetadata(PATH_METADATA, controller),
    Reflect.getMetadata(PATH_METADATA, handler),
  ]
    .join('/')
    .replace(/\/+/g, '/')
    .replace(/(.)\/$/, '$1');
  return `${RequestMethod[verb]} ${url}`;
}

/**
 * Compares every request that passed its route's guards with the route's
 * `@Access` declaration.
 *
 * It runs after the guards, so it sees only a request they admitted, and it
 * asks one question: would the declaration have admitted this caller
 * (evaluate.ts)? When the answer is no:
 *
 *  - `observe` (the default): the request continues exactly as it would
 *    without this class, and the case is recorded;
 *  - `enforce`: the request is refused, 403 `access_policy_denied`;
 *  - `off`: nothing is looked at.
 *
 * A failure inside this class is never the caller's problem in `observe`:
 * whatever throws here, the request continues as if the class were absent.
 * In `enforce` a failure to evaluate fails closed, 503
 * `access_policy_unavailable`, except on a route that asks for no credential.
 *
 * It also leaves the resolved caller on `req.principal` for the handler, on
 * routes no guard stands in front of as well (there it is `anonymous`).
 */
@Injectable()
export class AccessPolicyInterceptor implements NestInterceptor {
  private readonly logger = new Logger('AccessPolicy');
  private readonly routes = new WeakMap<object, RouteAccess | null>();
  private readonly errorsLogged = new Map<string, number>();

  constructor(
    private readonly settings: SettingsService,
    private readonly observations: AccessObservationsService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const { route, mode } = this.subject(context);
    if (!route || mode === 'off') return next.handle();

    let principal: Principal;
    let verdict: Verdict;
    try {
      principal = attachPrincipal(context.switchToHttp().getRequest<Request>());
      verdict = evaluate(route.policy, principal);
    } catch (error) {
      this.fault(route.key, 'evaluate', error);
      const open = route.policy.kind === 'public' || route.policy.kind === 'client-auth';
      if (mode !== 'enforce' || open) return next.handle();
      throw refusal(
        new ServiceUnavailableException({
          statusCode: 503,
          error: ACCESS_POLICY_UNAVAILABLE,
          message: 'Access to this route could not be checked; try again',
        }),
        'unavailable',
      );
    }
    if (verdict.allowed) return next.handle();

    this.observations.record({
      route: route.key,
      mode,
      policy: route.described,
      principal: principalLabel(principal),
      clientId: principal.kind === 'anonymous' ? null : principal.clientId,
      reason: verdict.reason,
    });
    if (mode !== 'enforce') return next.handle();
    throw refusal(
      new ForbiddenException({
        statusCode: 403,
        error: ACCESS_POLICY_DENIED,
        message: 'This credential is not accepted on this route',
        reason: verdict.reason,
      }),
      'forbidden',
    );
  }

  /** The route's declaration and the mode in force. Unreadable: no route, which is "leave alone". */
  private subject(context: ExecutionContext): {
    route: RouteAccess | null;
    mode: AccessPolicyMode;
  } {
    try {
      return {
        route: this.routeOf(context),
        mode: accessPolicyMode(this.settings.raw(ACCESS_POLICY_MODE)),
      };
    } catch (error) {
      this.fault('unknown', 'route', error);
      return { route: null, mode: DEFAULT_ACCESS_POLICY_MODE };
    }
  }

  /** The declaration of the route being served; null for a handler without one. */
  private routeOf(context: ExecutionContext): RouteAccess | null {
    const handler = context.getHandler();
    const known = this.routes.get(handler);
    if (known !== undefined) return known;
    const controller = context.getClass();
    const policy = declaredAccess(controller as Controller, handler.name);
    const key = routeKey(controller, handler);
    const route = policy && key ? { key, policy, described: describeAccess(policy) } : null;
    this.routes.set(handler, route);
    return route;
  }

  /** Where this class failed and the class of the error; never its message. Never throws. */
  private fault(route: string, stage: string, error: unknown): void {
    try {
      const name = error instanceof Error ? error.name : 'Error';
      const key = `${route}|${stage}|${name}`;
      const now = Date.now();
      if (now - (this.errorsLogged.get(key) ?? 0) < ERROR_LOG_EVERY_MS) return;
      if (this.errorsLogged.size >= MAX_ERROR_KEYS) this.errorsLogged.clear();
      this.errorsLogged.set(key, now);
      this.logger.warn(JSON.stringify({ event: 'access.policy_error', route, stage, error: name }));
    } catch {
      // nothing left to do
    }
  }
}
