import { BadRequestException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { fakeBrowser } from '../../auth/session/session.test-fixture';
import { refusal } from '../../common/problem/refusal';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../../security-events/security-events.test-fixture';
import { ATTEMPT_ROUTES } from '../../security-events/attempt-routes';
import { TwoFactorStepUpController } from '../two-factor-step-up.controller';

/**
 * POST /v1/auth/identity/2fa/verify answered `{ verified: true }` and wrote
 * `step_up.succeeded` while nothing about the session changed. Now a right
 * code raises the session of the same account, and the event is written
 * only when a session was raised.
 */
const config = { get: (key: string) => (key === 'SESSION_SECRET' ? 'secret' : undefined) };

function setup() {
  const secondFactor = {
    verify: jest.fn(async (_userId: string, code: string) => {
      if (code === '123456') return 'totp' as const;
      throw refusal(
        new BadRequestException('Invalid verification code'),
        'invalid_code',
        'second_factor_failed',
      );
    }),
  };
  return {
    secondFactor,
    controller: new TwoFactorStepUpController(secondFactor as never, config as never),
  };
}
const verify = (
  controller: TwoFactorStepUpController,
  browser: ReturnType<typeof fakeBrowser>,
  code = '123456',
) =>
  controller.verify(
    'user-1',
    { code },
    browser.req as unknown as Request,
    browser.res as unknown as Response,
  );

let events: CapturedSecurityEvents;
beforeEach(() => {
  events = captureSecurityEvents();
});
afterEach(() => events.restore());
const stepUps = () => events.parsed().filter((e) => e.event === 'step_up.succeeded');

describe('a second-factor confirmation inside a session', () => {
  it('raises the session of the same account: amr gains the factor and mfa, under a new session id', async () => {
    const { controller } = setup();
    const browser = fakeBrowser({ userId: 'user-1', amr: ['pwd'], authAt: 1 });
    await expect(verify(controller, browser)).resolves.toEqual({
      verified: true,
      raised: true,
      amr: ['pwd', 'totp', 'mfa'],
    });
    expect(browser.req.session.id).toBe('sid-1');
    expect(browser.req.session).toMatchObject({ userId: 'user-1', amr: ['pwd', 'totp', 'mfa'] });
    expect(browser.req.session.authAt).toBeGreaterThan(1);
    expect(stepUps()).toEqual([
      expect.objectContaining({
        subjectUserId: 'user-1',
        details: expect.objectContaining({ kind: 'totp' }),
      }),
    ]);
  });

  it('keeps the passkey ceremony a session already had', async () => {
    const { controller } = setup();
    const browser = fakeBrowser({
      userId: 'user-1',
      amr: ['fido'],
      passkeyAuth: { userId: 'user-1', at: 1_800_000_000 },
    });
    await verify(controller, browser);
    expect(browser.req.session.passkeyAuth).toEqual({ userId: 'user-1', at: 1_800_000_000 });
  });

  it('raises nothing, and records no step-up, for a caller without a session of that account', async () => {
    const { controller } = setup();
    for (const before of [{}, { userId: 'somebody-else', amr: ['pwd'] }]) {
      const browser = fakeBrowser(before);
      await expect(verify(controller, browser)).resolves.toEqual({ verified: true, raised: false });
      expect(browser.req.session.id).toBe('sid-0');
      expect(browser.req.session.amr).toEqual(before.amr);
    }
    expect(stepUps()).toEqual([]);
  });

  it('a wrong code raises nothing', async () => {
    const { controller } = setup();
    const browser = fakeBrowser({ userId: 'user-1', amr: ['pwd'] });
    await expect(verify(controller, browser, '000000')).rejects.toMatchObject({ status: 400 });
    expect(browser.req.session.amr).toEqual(['pwd']);
    expect(stepUps()).toEqual([]);
  });

  it('the route table writes the refusal, and leaves success to the handler', () => {
    expect(ATTEMPT_ROUTES['TwoFactorStepUpController.verify']).toEqual({
      kind: 'totp',
      refused: 'step_up.refused',
    });
  });
});
