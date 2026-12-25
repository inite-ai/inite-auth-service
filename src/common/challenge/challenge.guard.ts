import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { requestContext } from '../request-context';
import { ChallengeService, type ChallengeScope } from './challenge.service';
import { CHALLENGE_HEADER, challengeTokenOf, enforceChallenge } from './challenge-enforce';
import { emitSecurityEvent } from '../../security-events/emit';

export { CHALLENGE_HEADER };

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
    await enforceChallenge(
      this.challenge,
      {
        token: challengeTokenOf(req.headers),
        action: need.action,
        route: `${req.method} ${String((req.route as { path?: unknown } | undefined)?.path ?? req.path)}`,
        ip: requestContext.get()?.ip,
      },
      emitSecurityEvent,
    );
    return true;
  }
}
