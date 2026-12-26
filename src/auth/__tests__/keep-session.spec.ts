import type { Request } from 'express';
import { cutSessions, keepSession, sessionCutoffMiddleware } from '../session/session-cutoff';

/**
 * A password change ends every session of the account and keeps the one that
 * made it (identity.controller.ts): that session is stamped after the cutoff,
 * every other one of the account is older than it.
 */
describe('keepSession', () => {
  const store = new Map<string, string>();
  const redis = {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => void store.set(key, value),
  };
  const session = (data: Record<string, unknown>) => {
    const s = {
      ...data,
      destroyed: false,
      saved: 0,
      save: (done: (err?: unknown) => void) => {
        s.saved += 1;
        done();
      },
      destroy: (done: () => void) => {
        s.destroyed = true;
        done();
      },
    };
    return s;
  };
  const present = async (s: ReturnType<typeof session>) => {
    await sessionCutoffMiddleware(redis)(
      { session: s } as unknown as Request,
      {} as never,
      () => undefined,
    );
    return !s.destroyed;
  };

  beforeEach(() => store.clear());

  it('the session that made the change survives the cutoff; another of the same account does not', async () => {
    const mine = session({ userId: 'u1', authAt: 1_000 });
    const other = session({ userId: 'u1', authAt: 2_000 });
    await cutSessions(redis, 'u1');

    await keepSession({ session: mine } as unknown as Request, 'u1');

    expect(mine.saved).toBe(1);
    expect(await present(mine)).toBe(true);
    expect(await present(other)).toBe(false);
  });

  it('does not stamp a session of another account, or a request without one', async () => {
    const theirs = session({ userId: 'u2', authAt: 1_000 });
    await keepSession({ session: theirs } as unknown as Request, 'u1');
    expect(theirs).toMatchObject({ authAt: 1_000, saved: 0 });
    await expect(keepSession({} as Request, 'u1')).resolves.toBeUndefined();
  });
});
