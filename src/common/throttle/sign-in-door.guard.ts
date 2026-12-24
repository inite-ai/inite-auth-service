import { randomBytes } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { defaultThrottleTracker } from '../network-throttler.guard';
import { SESSION_COOKIE_OPTIONS } from '../session-cookie';
import { SignInCaller, SignInDoorName, SignInPressureService } from './sign-in-pressure.service';

/** Route metadata: which sign-in method a handler completes. */
export const SIGN_IN_DOOR = 'inite:sign-in-door';

/**
 * A random id for the browser, set only while the many-addresses mode is on:
 * a person whose address changes (mobile, a new network) is still a caller
 * this server has seen sign in. `__Host-`: only this host can set it.
 */
export const DEVICE_COOKIE = '__Host-inite.dev';
const DEVICE_COOKIE_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;

type DoorRequest = Request & { signInCaller?: SignInCaller };

/** Who the guard saw at the door, for the interceptor that records the outcome. */
export function signInCallerOf(req: Request): SignInCaller {
  return (req as DoorRequest).signInCaller ?? { address: defaultThrottleTracker(req) };
}

function deviceIdOf(req: Request): string | null {
  const raw = (req.cookies as Record<string, unknown> | undefined)?.[DEVICE_COOKIE];
  return typeof raw === 'string' && DEVICE_ID.test(raw) ? raw : null;
}

/**
 * Before a sign-in attempt: is this method being held for callers it has not
 * seen (sign-in-pressure.service.ts)? Then 429 with Retry-After. Does
 * nothing while the mode is off, and nothing when Redis does not answer.
 */
@Injectable()
export class SignInDoorGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly pressure: SignInPressureService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const door = this.reflector.get<SignInDoorName | undefined>(SIGN_IN_DOOR, context.getHandler());
    if (!door) return true;
    const http = context.switchToHttp();
    const req = http.getRequest<DoorRequest>();
    const res = http.getResponse<Response>();
    // The address is req.ip as clientIpMiddleware resolved it from trusted
    // hops (client-ip.ts): never a header the caller wrote.
    const caller: SignInCaller = {
      address: defaultThrottleTracker(req),
      deviceId: deviceIdOf(req),
    };
    req.signInCaller = caller;

    const retryAfter = await this.pressure.heldFor(door, caller);
    if (retryAfter !== null) {
      res.setHeader('Retry-After', String(retryAfter));
      throw new HttpException(
        {
          message: 'Sign-in is busy right now. Try again later.',
          error: 'signin_rate_limited',
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (!caller.deviceId && this.pressure.enabled()) {
      // Before the handler: several of them answer through the raw response,
      // and a header cannot be added once that has been sent. The id means
      // nothing until a sign-in with it succeeds.
      caller.deviceId = randomBytes(32).toString('base64url');
      res.cookie(DEVICE_COOKIE, caller.deviceId, {
        ...SESSION_COOKIE_OPTIONS,
        maxAge: DEVICE_COOKIE_MAX_AGE_MS,
      });
    }
    return true;
  }
}
