import type { Request, Response } from 'express';
import { AuthController } from '../auth.controller';
import { fakeSecondStepGate } from '../session/first-factor.test-fixture';

let secondStep: ReturnType<typeof fakeSecondStepGate>;
beforeEach(() => {
  secondStep = fakeSecondStepGate();
});
afterEach(() => secondStep.restore());

/**
 * A password reset signs the person in. Like every other sign-in it binds a
 * NEW session: the id the browser arrived with is never the one that ends up
 * holding the account (session/establish-session.ts).
 */
function browser(before: Record<string, unknown> = {}) {
  const saved: string[] = [];
  let generation = 0;
  const make = (data: Record<string, unknown>) => {
    const id = `sid-${generation++}`;
    const session: Record<string, unknown> = {
      ...data,
      id,
      regenerate: (done: (err?: unknown) => void) => {
        req.session = make({});
        done();
      },
      save: (done: (err?: unknown) => void) => {
        saved.push(id);
        done();
      },
    };
    return session;
  };
  const req = { session: make(before) } as unknown as { session: Record<string, unknown> };
  const res = { cookie: jest.fn() };
  return { req, res, saved };
}

const user = { id: 'user-1', did: 'did:key:u', email: 'a@example.com', name: 'A' };

function controller() {
  const authService = {
    resetPassword: jest.fn().mockResolvedValue({ user, accessToken: 'session.jwt', oauthParams: undefined }),
  };
  const config = { get: (key: string) => (key === 'SESSION_SECRET' ? 'secret' : undefined) };
  return {
    authService,
    controller: new AuthController(authService as never, config as never),
  };
}

describe('POST /auth/password/reset', () => {
  it('binds the account to a regenerated session and signs the new id into the cookie', async () => {
    const { req, res, saved } = browser({ userId: 'somebody-before', amr: ['fido'] });
    const { controller: ctrl } = controller();

    const body = await ctrl.resetPassword(
      { token: 't', password: 'N3w-long-passphrase!' } as never,
      req as unknown as Request,
      res as unknown as Response,
    );

    expect(req.session.id).toBe('sid-1');
    // The mailed link is what was proven, not knowledge of a password.
    expect(req.session).toMatchObject({ userId: user.id, amr: ['magic-link'] });
    expect(saved).toEqual(['sid-1']);
    expect(res.cookie).toHaveBeenCalledTimes(1);
    expect(String(res.cookie.mock.calls[0][1])).toMatch(/^s:sid-1\./);
    expect(body).toMatchObject({ access_token: 'session.jwt', user: { id: user.id } });
  });

  it('a token that does not reset anything leaves the session as it was', async () => {
    const { req, res, saved } = browser({ userId: 'somebody-before' });
    const { controller: ctrl, authService } = controller();
    authService.resetPassword.mockRejectedValue(new Error('Invalid reset token'));

    await expect(
      ctrl.resetPassword({ token: 'bad', password: 'x' } as never, req as unknown as Request, res as unknown as Response),
    ).rejects.toThrow('Invalid reset token');

    expect(req.session).toMatchObject({ id: 'sid-0', userId: 'somebody-before' });
    expect(saved).toEqual([]);
    expect(res.cookie).not.toHaveBeenCalled();
  });
});
