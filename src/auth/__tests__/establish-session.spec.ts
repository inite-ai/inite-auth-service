import type { Request, Response } from 'express';
import { establishSession } from '../session/establish-session';

/**
 * express-session's `regenerate` destroys the session and puts a NEW object
 * on `req.session` under a new id. The stand-in below does the same, so a
 * helper that keeps writing to the object it held before the call is caught.
 */
function browser(before: Record<string, unknown> = {}) {
  const saved: Array<{ id: string; data: Record<string, unknown> }> = [];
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
        saved.push({ id, data: session });
        done();
      },
    };
    return session;
  };
  const req = { session: make(before) } as unknown as { session: Record<string, unknown> };
  const res = { cookie: jest.fn() };
  return { req, res, saved };
}

const bind = { sessionSecret: 'secret', userId: 'user-1', amr: ['fido', 'mfa'] };

describe('a sign-in binds the regenerated session', () => {
  it('writes the account to the new session, saves it under the new id and signs that id', async () => {
    const { req, res, saved } = browser({ userId: 'somebody-before' });
    await establishSession(req as unknown as Request, res as unknown as Response, bind);

    expect(req.session.id).toBe('sid-1');
    expect(req.session.userId).toBe('user-1');
    expect(req.session.amr).toEqual(['fido', 'mfa']);
    expect(typeof req.session.authAt).toBe('number');
    expect(saved).toHaveLength(1);
    expect(saved[0]!.id).toBe('sid-1');
    const [, cookie, options] = res.cookie.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(cookie.startsWith('s:sid-1.')).toBe(true);
    expect(options).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax' });
  });

  it('records the passkey ceremony on the new session', async () => {
    const { req, res } = browser();
    const passkeyAt = new Date(1_800_000_000_000);
    await establishSession(req as unknown as Request, res as unknown as Response, { ...bind, passkeyAt });
    expect(req.session.passkeyAuth).toEqual({ userId: 'user-1', at: 1_800_000_000 });
  });

  it('carries nothing over from the session before, except this account\'s own sign-up', async () => {
    const own = { userId: 'user-1', own: true, email: 'a@example.test' };
    const mine = browser({ signup: own, acr: 'x' });
    await establishSession(mine.req as unknown as Request, mine.res as unknown as Response, bind);
    expect(mine.req.session.signup).toEqual(own);
    expect(mine.req.session.acr).toBeUndefined();

    const other = browser({ signup: { ...own, userId: 'user-2' } });
    await establishSession(other.req as unknown as Request, other.res as unknown as Response, bind);
    expect(other.req.session.signup).toBeUndefined();
  });

  it('does nothing without a session to bind', async () => {
    const res = { cookie: jest.fn() };
    await establishSession({} as Request, res as unknown as Response, bind);
    expect(res.cookie).not.toHaveBeenCalled();
  });
});
