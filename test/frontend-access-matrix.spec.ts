import { AccessDenied, createAccess, sessionCaller } from '../frontend/lib/access-gate';
import {
  accessMatrix,
  matrixTitle,
  policy,
  roleOf,
  sectionsFor,
  type Role,
} from '../frontend/lib/access-policy';

/**
 * The UI's access policy against its real gate (the INITE family's access
 * model, rule 11): every role, and a visitor with no session, by every
 * section by read and write. The cases come from the policy, so a section or
 * a role added there is tested here without a line.
 *
 * The gate is driven as the page drives it: `sessionCaller` asks a stand-in
 * for the API who the cookie signs in, exactly as lib/access.ts binds it.
 */

/** What the API shows an account about itself, per role: the shapes src/identity/self-profile.ts lets out. */
const METADATA: Record<Role, Record<string, unknown>[]> = {
  operator: [
    { roles: ['superadmin'] },
    { isSuperadmin: true },
    { isAdmin: true, roles: ['admin', 'superadmin'] },
  ],
  account: [
    {},
    { isAdmin: true },
    { roles: ['admin'] },
    { isAdmin: true, roles: ['admin'], companyId: 'c_1' },
    { isSuperadmin: 'yes' },
  ],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A stand-in for the API: a session that holds this account, or none. */
function api(metadata: Record<string, unknown> | null) {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const fetcher = (url: string, init: { headers: Record<string, string> }) => {
    asked.push({ url, headers: init.headers });
    if (url.endsWith('/v1/auth/session/me')) {
      return Promise.resolve(
        json(
          metadata
            ? { authenticated: true, access_token: 'token-of-the-session' }
            : { authenticated: false },
        ),
      );
    }
    if (url.endsWith('/v1/auth/identity/me')) {
      return Promise.resolve(
        init.headers.authorization === 'Bearer token-of-the-session'
          ? json({ id: 'u_1', metadata })
          : json({}, 401),
      );
    }
    return Promise.resolve(json({}, 404));
  };
  return { fetcher, asked };
}

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}

function gate(metadata: Record<string, unknown> | null) {
  const { fetcher, asked } = api(metadata);
  const access = createAccess({
    resolve: () => sessionCaller('http://api.test', metadata ? 'session=1' : 'other=1', fetcher),
    redirect: (to: string): never => {
      throw new Redirected(to);
    },
  });
  return { access, asked };
}

const passes = (run: () => Promise<unknown>) =>
  run().then(
    () => true,
    (error: unknown) => {
      if (error instanceof AccessDenied) return false;
      throw error;
    },
  );

describe('the access matrix of the UI, from its policy', () => {
  for (const c of accessMatrix()) {
    const accounts = c.role ? METADATA[c.role] : [null];
    it.each(accounts.map((m) => [JSON.stringify(m), m] as const))(
      `${matrixTitle(c)} (%s)`,
      async (_shown, metadata) => {
        if (metadata) expect(roleOf(metadata)).toBe(c.role);
        const { access } = gate(metadata);
        expect(await passes(() => access.requireSection(c.section, c.action))).toBe(c.allowed);
      },
    );
  }

  it('holds every role and section the policy has', () => {
    const cases = accessMatrix();
    expect(cases).toHaveLength((policy.roles.length + 1) * Object.keys(policy.sections).length * 2);
    // Somebody is refused and somebody is let in: a policy that answers one thing proves no gate.
    expect(new Set(cases.map((c) => c.allowed))).toEqual(new Set([true, false]));
  });
});

describe('a page behind the gate', () => {
  it('sends a visitor with no session to sign in', async () => {
    await expect(gate(null).access.page('console')).rejects.toMatchObject({ to: '/login' });
  });

  it('sends an account that is not the operator from the console to its own page', async () => {
    await expect(
      gate({ isAdmin: true, roles: ['admin'], companyId: 'c_1' }).access.page('console'),
    ).rejects.toMatchObject({ to: '/account' });
  });

  it('opens the console to the operator, and says what else is open', async () => {
    const scope = await gate({ roles: ['superadmin'] }).access.page('console');
    expect(scope.role).toBe('operator');
    expect(scope.may('account')).toBe(true);
  });

  it('draws the menu from the same policy', () => {
    expect(sectionsFor(roleOf({ roles: ['superadmin'] }))).toEqual(['console', 'account']);
    expect(sectionsFor(roleOf({ isAdmin: true }))).toEqual(['account']);
    expect(sectionsFor(null)).toEqual([]);
  });
});

describe('who the request signs in', () => {
  it('asks nothing of the API without a cookie', async () => {
    const { fetcher, asked } = api({ roles: ['superadmin'] });
    expect(await sessionCaller('http://api.test', null, fetcher)).toBeNull();
    expect(asked).toEqual([]);
  });

  it('shows the cookie to the session endpoint only, and the token to the account endpoint only', async () => {
    const { fetcher, asked } = api({ roles: ['superadmin'] });
    await sessionCaller('http://api.test', 'session=1', fetcher);
    expect(asked).toEqual([
      { url: 'http://api.test/v1/auth/session/me', headers: { cookie: 'session=1' } },
      {
        url: 'http://api.test/v1/auth/identity/me',
        headers: { authorization: 'Bearer token-of-the-session' },
      },
    ]);
  });

  it('is nobody when the API refuses the token', async () => {
    const fetcher = (url: string) =>
      Promise.resolve(
        url.endsWith('/session/me')
          ? json({ authenticated: true, access_token: 'stale' })
          : json({}, 401),
      );
    expect(await sessionCaller('http://api.test', 'session=1', fetcher)).toBeNull();
  });

  it.each([
    [
      'the session endpoint',
      (url: string) =>
        Promise.resolve(
          url.endsWith('/session/me')
            ? json({}, 502)
            : json({ metadata: { roles: ['superadmin'] } }),
        ),
    ],
    [
      'the account endpoint',
      (url: string) =>
        Promise.resolve(
          url.endsWith('/session/me')
            ? json({ authenticated: true, access_token: 't' })
            : json({}, 503),
        ),
    ],
  ])('fails, and opens nothing, when %s does not answer', async (_what, fetcher) => {
    const access = createAccess({
      resolve: () => sessionCaller('http://api.test', 'session=1', fetcher),
      redirect: (to: string): never => {
        throw new Redirected(to);
      },
    });
    // Not a redirect to the sign-in: a restart of the API signs nobody out.
    await expect(access.page('console')).rejects.toThrow(/^access: /);
  });
});
