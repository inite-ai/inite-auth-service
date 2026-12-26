import { SESSION_COOKIE } from '../../common/session-cookie';

/**
 * A browser's session as express-session keeps it, for specs: `regenerate`
 * destroys the session and puts a NEW object on `req.session` under a new
 * id, so a helper that keeps writing to the object it held before the call
 * is caught. `stored` is what the session store holds, by id; `cookie()` is
 * the signed id the browser was last handed.
 */
export function fakeBrowser(before: Record<string, unknown> = {}) {
  const stored = new Map<string, Record<string, unknown>>();
  let generation = 0;
  const make = (data: Record<string, unknown>) => {
    const id = `sid-${generation++}`;
    const session: Record<string, unknown> = {
      ...data,
      id,
      regenerate: (done: (err?: unknown) => void) => {
        stored.delete(id);
        req.session = make({});
        done();
      },
      save: (done: (err?: unknown) => void) => {
        stored.set(id, session);
        done();
      },
    };
    return session;
  };
  const req = {
    session: make(before),
    get: () => undefined,
    headers: {},
  } as unknown as { session: Record<string, unknown> };
  const res = { cookie: jest.fn(), json: jest.fn(), redirect: jest.fn(), clearCookie: jest.fn() };
  const cookie = (): string | undefined =>
    (res.cookie.mock.calls as Array<[string, string]>)
      .filter(([name]) => name === SESSION_COOKIE)
      .pop()?.[1];
  return { req, res, stored, cookie };
}
