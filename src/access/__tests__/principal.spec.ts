import type { AccessPolicy } from '../access.decorator';
import { evaluate } from '../evaluate';
import { requirePerson } from '../current-principal.decorator';
import { attachPrincipal, type Principal, principalLabel, resolvePrincipal } from '../principal';
import { routeTable } from './route-table';

/**
 * One resolver says who is calling. Each shape a guard leaves on `req.user`
 * resolves to exactly one kind of principal, and the declaration of every
 * route admits the callers its guards admit and no other kind.
 */
const scope = (...s: string[]) => new Set(s);
const personToken = (over: Record<string, unknown> = {}) => ({
  kind: 'user',
  userId: 'u1',
  did: 'did:web:x:users:u1',
  email: null,
  metadata: null,
  scope: scope('openid'),
  clientId: null,
  passkeyAt: null,
  tokenUse: 'session',
  ...over,
});
const machineToken = (over: Record<string, unknown> = {}) => ({
  kind: 'machine',
  sub: 'svc',
  clientId: 'svc',
  audience: null,
  companyId: null,
  scope: scope(),
  ...over,
});

const callers = {
  anonymous: {},
  cookie: { user: { userId: 'u1' }, session: { userId: 'u1', authAt: 1_700_000_000_000 } },
  sessionToken: { user: personToken() },
  accessToken: { user: personToken({ tokenUse: 'access', clientId: 'app' }) },
  authResourceToken: {
    user: personToken({ tokenUse: 'access', clientId: 'app', authResource: true }),
  },
  agentForPerson: {
    user: personToken({
      tokenUse: 'access',
      clientId: 'dcr_1',
      actor: { sub: 'did:web:x:agents:a1', clientId: 'dcr_1' },
    }),
  },
  platformOperator: { user: personToken({ metadata: { roles: ['superadmin'] } }) },
  tenantOperator: { user: personToken({ metadata: { isAdmin: true, companyId: 'c1' } }) },
  adminOfNothing: { user: personToken({ metadata: { isAdmin: true } }) },
  machine: (...s: string[]) => ({ user: machineToken({ scope: scope(...s) }) }),
  machineOperator: (...s: string[]) => ({
    user: machineToken({ scope: scope(...s), operatorClient: { companyId: null } }),
  }),
  selfAgent: {
    user: machineToken({
      sub: 'did:web:x:agents:dcr_0123',
      clientId: 'dcr_0123',
      dynamicClient: true,
      scope: scope('wallet:pay'),
    }),
  },
  exchanged: { user: machineToken({ delegated: true, scope: scope('scim:write') }) },
};
const who = (req: object): Principal => resolvePrincipal(req);

describe('the caller is resolved in one place', () => {
  it.each([
    ['no guard authenticated anybody', callers.anonymous, 'anonymous'],
    ['a session cookie with no guard behind it', { session: { userId: 'u1' } }, 'anonymous'],
    ['the browser session', callers.cookie, 'person:session-cookie'],
    ["this server's own token", callers.sessionToken, 'person:session-token'],
    ['an access token of a client', callers.accessToken, 'person:access-token'],
    ['an agent acting for a person', callers.agentForPerson, 'agent:delegated'],
    ['a service', callers.machine('scim:read'), 'machine:provisioned'],
    ['a self-registered agent', callers.selfAgent, 'agent:autonomous'],
    ['an exchanged token', callers.exchanged, 'machine:provisioned:delegated'],
    ['a shape with an unknown kind', { user: { kind: 'other', userId: 'u1' } }, 'anonymous'],
    ['an empty user id', { user: { userId: '' } }, 'anonymous'],
  ])('%s', (_name, req, label) => {
    expect(principalLabel(who(req))).toBe(label);
  });

  it('a person carries the client, the audience rule, the time of authentication and the reach', () => {
    const cookie = who(callers.cookie);
    expect(cookie).toMatchObject({ userId: 'u1', clientId: null, operator: null });
    expect(cookie.kind === 'person' && cookie.authAt?.getTime()).toBe(1_700_000_000_000);
    expect(who(callers.authResourceToken)).toMatchObject({ clientId: 'app', authResource: true });
    expect(who(callers.platformOperator)).toMatchObject({ operator: 'platform' });
    expect(who(callers.tenantOperator)).toMatchObject({ operator: 'tenant' });
    expect(who(callers.adminOfNothing)).toMatchObject({ operator: null });
  });

  it('an agent names the person it acts for, and is never that person', () => {
    const agent = who(callers.agentForPerson);
    expect(agent).toMatchObject({
      kind: 'agent',
      onBehalfOf: 'u1',
      agentId: 'did:web:x:agents:a1',
    });
    expect(() => requirePerson(agent)).toThrow('Authentication as a person is required');
    expect(() => requirePerson(who(callers.machine()))).toThrow();
    expect(() => requirePerson(who(callers.anonymous))).toThrow();
    expect(requirePerson(who(callers.cookie)).userId).toBe('u1');
  });

  it('a machine is an operator only once a guard has read its client row', () => {
    expect(who(callers.machine('admin:audit:read'))).toMatchObject({ operator: null });
    expect(who(callers.machineOperator('admin:audit:read'))).toMatchObject({
      operator: 'platform',
    });
  });

  it('attachPrincipal leaves the answer on the request', () => {
    const req: { user: unknown; principal?: Principal } = { user: { userId: 'u1' } };
    expect(attachPrincipal(req)).toBe(req.principal);
    expect(req.principal?.kind).toBe('person');
  });
});

/** The callers the guards of a route admit today, by what the route declares. */
function admitted(policy: AccessPolicy): object[] {
  switch (policy.kind) {
    case 'public':
    case 'client-auth':
      return Object.values(callers).map((c) => (typeof c === 'function' ? c() : c));
    case 'session':
      return [callers.cookie, callers.sessionToken];
    case 'person':
      if (policy.audience === 'any') {
        return [callers.sessionToken, callers.accessToken, callers.agentForPerson];
      }
      return policy.audience === 'auth-resource'
        ? [callers.sessionToken, callers.authResourceToken]
        : [callers.sessionToken];
    case 'machine':
      return [
        callers.machine(policy.scope),
        ...(policy.scope === 'scim:read' ? [callers.machine('scim:write')] : []),
      ];
    case 'operator':
      return [
        callers.platformOperator,
        ...(policy.scope === 'tenant' ? [callers.tenantOperator] : []),
        ...(policy.machine ? [callers.machineOperator(policy.machine)] : []),
      ];
    case 'person-or-agent':
      return [];
  }
}

/** Callers no declaration but an unguarded one admits. */
function refused(policy: AccessPolicy): object[] {
  switch (policy.kind) {
    case 'public':
    case 'client-auth':
      return [];
    case 'session':
      return [callers.anonymous, callers.accessToken, callers.agentForPerson, callers.machine()];
    case 'person':
      return [
        callers.anonymous,
        callers.cookie,
        callers.selfAgent,
        callers.machine('admin'),
        ...(policy.audience === 'any' ? [] : [callers.accessToken, callers.agentForPerson]),
        ...(policy.audience === 'auth' ? [callers.authResourceToken] : []),
      ];
    case 'machine':
      return [
        callers.anonymous,
        callers.sessionToken,
        callers.platformOperator,
        callers.selfAgent,
        callers.machine('some:other'),
      ];
    case 'operator':
      return [
        callers.anonymous,
        callers.sessionToken,
        callers.adminOfNothing,
        callers.agentForPerson,
        callers.selfAgent,
        callers.machine(policy.machine ?? 'admin'),
        callers.machineOperator('some:other'),
        ...(policy.scope === 'platform' ? [callers.tenantOperator] : []),
        ...(policy.machine ? [] : [callers.machineOperator('admin')]),
      ];
    case 'person-or-agent':
      return [callers.anonymous, callers.machine(policy.scope)];
  }
}

describe('every route: the declaration admits whom its guards admit', () => {
  const rows = routeTable().filter((r) => r.declared);

  it('covers every route of the application', () => {
    expect(rows.length).toBeGreaterThan(150);
  });

  it.each(rows.map((r) => [r.route, r.declared!] as const))('%s', (_route, policy) => {
    for (const req of admitted(policy)) {
      expect({ who: principalLabel(who(req)), verdict: evaluate(policy, who(req)) }).toEqual({
        who: principalLabel(who(req)),
        verdict: { allowed: true },
      });
    }
    for (const req of refused(policy)) {
      expect(evaluate(policy, who(req)).allowed).toBe(false);
    }
  });

  it('says why', () => {
    const reason = (policy: AccessPolicy, req: object) => {
      const verdict = evaluate(policy, who(req));
      return verdict.allowed ? 'allowed' : verdict.reason;
    };
    const person: AccessPolicy = { kind: 'person', audience: 'auth' };
    expect(reason(person, callers.anonymous)).toBe('anonymous');
    expect(reason(person, callers.accessToken)).toBe('wrong_audience');
    expect(reason(person, callers.cookie)).toBe('wrong_credential');
    expect(reason(person, callers.agentForPerson)).toBe('agent_not_admitted');
    expect(reason(person, callers.machine())).toBe('not_a_person');
    expect(reason({ ...person, scope: 'x' }, callers.sessionToken)).toBe('missing_scope');
    expect(reason({ kind: 'machine', scope: 'a' }, callers.sessionToken)).toBe('not_a_machine');
    expect(reason({ kind: 'machine', scope: 'a' }, callers.machine('b'))).toBe('missing_scope');
    const platform: AccessPolicy = { kind: 'operator', scope: 'platform' };
    expect(reason(platform, callers.sessionToken)).toBe('not_an_operator');
    expect(reason(platform, callers.tenantOperator)).toBe('operator_reach');
    expect(reason(platform, callers.machineOperator('admin'))).toBe('not_an_operator');
    expect(reason({ ...platform, machine: 'a' }, callers.machineOperator('b'))).toBe(
      'missing_scope',
    );
    const either: AccessPolicy = { kind: 'person-or-agent', scope: 'wallet:pay' };
    expect(reason(either, callers.selfAgent)).toBe('allowed');
    expect(reason(either, callers.sessionToken)).toBe('missing_scope');
  });
});
