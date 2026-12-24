import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { from, Observable, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import { SIGN_IN_DOOR, signInCallerOf } from './sign-in-door.guard';
import { SignInDoorName, SignInPressureService } from './sign-in-pressure.service';

/** A refused attempt: bad input, bad credentials, a refused account. Not a 429, not a 5xx. */
const REFUSED = new Set([400, 401, 403, 404, 423]);

/**
 * After a sign-in attempt: a refusal is counted against the method, a
 * completed sign-in makes its caller known (sign-in-pressure.service.ts).
 * Recording never changes the answer and never fails the request.
 */
@Injectable()
export class SignInDoorInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly pressure: SignInPressureService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const door = this.reflector.get<SignInDoorName | undefined>(SIGN_IN_DOOR, context.getHandler());
    if (!door) return next.handle();
    const caller = signInCallerOf(context.switchToHttp().getRequest<Request>());
    return next.handle().pipe(
      mergeMap((body: unknown) => from(this.pressure.recordSuccess(caller).then(() => body))),
      catchError((e: unknown) => {
        if (!(e instanceof HttpException) || !REFUSED.has(e.getStatus()))
          return throwError(() => e);
        return from(this.pressure.recordRefusal(door, caller)).pipe(
          mergeMap(() => throwError(() => e)),
        );
      }),
    );
  }
}
