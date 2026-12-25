import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { requestContext } from '../request-context';
import { emitSecurityEvent } from '../../security-events/emit';
import { ChallengeService, type ChallengeScope } from './challenge.service';

/** The request header the sign-in pages send the token in. */
export const CHALLENGE_HEADER = 'x-turnstile-token';

interface ChallengeRequirement {
  scope: ChallengeScope;
  /** The Turnstile action of this door: the widget is rendered with it and the token is checked against it. */
  action: string;
}

const CHALLENGE_KEY = 'challenge:requirement';

/**
 * Marks a door that asks for a challenge token when the operator has turned
 * the challenge on for its scope. Used with `@UseGuards(ChallengeGuard)`,
 * after the throttling guards: a flood is counted before Cloudflare is asked.
 */
export const RequiresChallenge = (scope: ChallengeScope, action: string) =>
  SetMetadata(CHALLENGE_KEY, { scope, action } satisfies ChallengeRequirement);

/**
 * Refuses a request to a marked door without a verified challenge token.
 * With the challenge off, or the door outside TURNSTILE_MODE, it does
 * nothing. It never authenticates anybody: it only refuses.
 */
@Injectable()
export class ChallengeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly challenge: ChallengeService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const need = this.reflector.get<ChallengeRequirement | undefined>(
      CHALLENGE_KEY,
      context.getHandler(),
    );
    if (!need || !this.challenge.applies(need.scope)) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers[CHALLENGE_HEADER];
    const outcome = await this.challenge.verify({
      token: Array.isArray(header) ? header[0] : header,
      action: need.action,
      ip: requestContext.get()?.ip,
    });
    if (outcome.result === 'passed') return true;

    const route = `${req.method} ${String((req.route as { path?: unknown } | undefined)?.path ?? req.path)}`;
    if (outcome.result === 'failed') {
      emitSecurityEvent({
        event: 'challenge.failed',
        reason: outcome.codes[0] ?? 'failed',
        route,
        details: { challengeAction: need.action, codes: outcome.codes },
      });
      throw new ForbiddenException({
        statusCode: 403,
        error: 'challenge_failed',
        message: 'The verification challenge was not completed. Complete it and try again.',
      });
    }

    const letThrough = this.challenge.failOpen();
    emitSecurityEvent({
      event: 'challenge.unavailable',
      reason: outcome.reason,
      route,
      details: { challengeAction: need.action, letThrough },
    });
    if (letThrough) return true;
    throw new ServiceUnavailableException({
      statusCode: 503,
      error: 'challenge_unavailable',
      message: 'The verification challenge could not be checked right now. Try again in a moment.',
    });
  }
}
