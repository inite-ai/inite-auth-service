import type { Request, Response } from 'express';
import { connectSecondStepGate, type FirstFactor, type SecondStepGate } from './first-factor';

/**
 * For a spec that drives a door by hand: the gate SecondStepService connects
 * when the application starts, with the accounts that owe a second step
 * named by the spec (none by default). `opened` records each pending step
 * the door left. Call `restore` in `afterEach`.
 */
export function fakeSecondStepGate(owing: string[] = []) {
  const opened: FirstFactor[] = [];
  const gate: SecondStepGate = {
    required: (userId, amr) =>
      Promise.resolve(owing.includes(userId) && !(amr.includes('fido') && amr.includes('mfa'))),
    open: (_req: Request, _res: Response, first: FirstFactor) => {
      opened.push(first);
      return Promise.resolve('https://auth.example.test/login/second-step');
    },
  };
  const previous = connectSecondStepGate(gate);
  return { opened, restore: () => void connectSecondStepGate(previous) };
}
