import { ForbiddenException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import { refusal } from '../problem/refusal';
import type { ChallengeService } from './challenge.service';

/** The request header the sign-in pages send the token in. */
export const CHALLENGE_HEADER = 'x-turnstile-token';

/** The token of a request, as its header carries it; a repeated header counts once. */
export function challengeTokenOf(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  const header = headers[CHALLENGE_HEADER];
  return Array.isArray(header) ? header[0] : header;
}

export interface ChallengeAsked {
  token: string | undefined;
  /** The Turnstile action of the door: the widget is rendered with it and the token is checked against it. */
  action: string;
  /** The route as the controller declares it, for the security event. */
  route: string;
  ip?: string | null;
}

/** The `error` codes of the two refusals made below. */
const CHALLENGE_REFUSALS: ReadonlySet<unknown> = new Set(['challenge_failed', 'challenge_unavailable']);

/** Whether an error is a refusal made here: a challenge not solved, or one that could not be checked. */
export function isChallengeRefusal(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  const body = error.getResponse();
  return (
    typeof body === 'object' && body !== null && CHALLENGE_REFUSALS.has((body as { error?: unknown }).error)
  );
}

/** What is recorded about a token that did not verify, or a verifier that did not answer. */
export type ChallengeRefusal =
  | {
      event: 'challenge.failed';
      reason: string;
      route: string;
      details: { challengeAction: string; codes: string[] };
    }
  | {
      event: 'challenge.unavailable';
      reason: string;
      route: string;
      details: { challengeAction: string; letThrough: boolean };
    };

/**
 * Where a refusal is recorded. The caller hands over the emitter of security
 * events: this file is in src/common and imports no feature folder.
 */
export type ChallengeReporter = (refusal: ChallengeRefusal) => void;

/**
 * Verify one token for one door, and refuse when it does not verify: 403
 * `challenge_failed`, or 503 `challenge_unavailable` when the verifier does
 * not answer and TURNSTILE_FAIL_OPEN is off. The one place a refusal for a
 * challenge is made, for the guard on a route and for a door that asks only
 * when a sign-in would create an account (signup-policy.service.ts).
 */
export async function enforceChallenge(
  challenge: ChallengeService,
  asked: ChallengeAsked,
  report: ChallengeReporter,
): Promise<void> {
  const outcome = await challenge.verify({
    token: asked.token,
    action: asked.action,
    ip: asked.ip,
  });
  if (outcome.result === 'passed') return;

  if (outcome.result === 'failed') {
    report({
      event: 'challenge.failed',
      reason: outcome.codes[0] ?? 'failed',
      route: asked.route,
      details: { challengeAction: asked.action, codes: outcome.codes },
    });
    throw refusal(
      new ForbiddenException({
        statusCode: 403,
        error: 'challenge_failed',
        message: 'The verification challenge was not completed. Complete it and try again.',
      }),
      'challenge_failed',
    );
  }

  const letThrough = challenge.failOpen();
  report({
    event: 'challenge.unavailable',
    reason: outcome.reason,
    route: asked.route,
    details: { challengeAction: asked.action, letThrough },
  });
  if (letThrough) return;
  throw refusal(
    new ServiceUnavailableException({
      statusCode: 503,
      error: 'challenge_unavailable',
      message: 'The verification challenge could not be checked right now. Try again in a moment.',
    }),
    'challenge_unavailable',
  );
}
