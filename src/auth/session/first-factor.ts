import { ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { refusal } from '../../common/problem/refusal';
import type { SignInDoor } from '../../security-events/catalogue';
import { establishSession } from './establish-session';

/** A first factor that succeeded: who, how, and where the sign-in goes on afterwards. */
export interface FirstFactor {
  sessionSecret: string;
  userId: string;
  amr: string[];
  door: SignInDoor;
  passkeyAt?: Date;
  /** The /authorize request the door itself carries (a mailed link, a reset link), for the page to resume. */
  oauthParams?: unknown;
  /** Where a redirect door would have sent the browser. */
  returnTo?: string;
}

/** What a JSON door answers while the second step is pending: no token, no profile. */
export const SECOND_STEP_REQUIRED = { mfa_required: true } as const;

export type FirstFactorOutcome =
  { pending: false } | { pending: true; answer: typeof SECOND_STEP_REQUIRED; redirectTo: string };

/** What decides, and holds, the second step (auth/second-step/second-step.service.ts). */
export interface SecondStepGate {
  /** Does this account owe a second step after these factors? */
  required(userId: string, amr: string[]): Promise<boolean>;
  /** Leave the pending step in this browser; returns the page that completes it. */
  open(req: Request, res: Response, first: FirstFactor): Promise<string>;
}

let gate: SecondStepGate | undefined;

/** Connect the gate (the service does, when the application starts). Returns the one before. */
export function connectSecondStepGate(
  next: SecondStepGate | undefined,
): SecondStepGate | undefined {
  const previous = gate;
  gate = next;
  return previous;
}

function connected(): SecondStepGate {
  // No sign-in completes without the question being asked: a server whose
  // gate is not wired refuses every door instead of skipping the second step.
  if (!gate) throw new Error('The second-step gate is not connected');
  return gate;
}

/**
 * Where every door goes once its first factor has succeeded.
 *
 * An account with two-factor on is not signed in yet: no session is bound
 * to it and the door hands out no token and no authorization code. What is
 * left in this browser is the pending step, and the door answers
 * `SECOND_STEP_REQUIRED` (a JSON door) or sends the browser to `redirectTo`
 * (a redirect door). Any other account gets its session, as before.
 */
export async function completeFirstFactor(
  req: Request,
  res: Response,
  first: FirstFactor,
): Promise<FirstFactorOutcome> {
  const secondStep = connected();
  if (!(await secondStep.required(first.userId, first.amr))) {
    await establishSession(req, res, first);
    return { pending: false };
  }
  const redirectTo = await secondStep.open(req, res, first);
  return { pending: true, answer: SECOND_STEP_REQUIRED, redirectTo };
}

/**
 * For a door that has no browser session and no page of this server (a
 * Telegram Mini App): an account that owes a second step is refused there,
 * and the product is told to send the person through the hosted sign-in.
 */
export async function refuseWhereNoSecondStep(userId: string, amr: string[]): Promise<void> {
  if (!(await connected().required(userId, amr))) return;
  throw refusal(
    new ForbiddenException({
      error: 'second_factor_required',
      error_description:
        'This account signs in with a second step, which this door cannot show; sign in through /authorize',
    }),
    'second_factor_required',
  );
}
