import { fakeSettings } from '../../common/settings/settings.test-fixture';
import {
  connectSecurityEventSinks,
  resetSecurityEventSinks,
} from '../../security-events/emit';
import type { SecurityEventRecord } from '../../security-events/catalogue';
import { callerMatch, introspectedKind } from '../introspection-decision';
import { TokenIntrospectionService } from '../token-introspection.service';

/**
 * RFC 7662: which tokens are ever active, for whom, and what the answer says.
 * The kinds are also checked against every token the server really signs in
 * tokens/__tests__/token-claims.contract.spec.ts.
 */
const NOW = Math.floor(Date.now() / 1000);
const REGISTERED = { iss: 'https://auth.example', iat: NOW, exp: NOW + 300 };

const person = { id: 'u-1', did: 'did:key:person', email: 'a@example.com', metadata: null };
const persona = { id: 'u-demo', did: 'did:inite:owner', email: 'ana@demo.invalid', metadata: { isDemo: true } };

const TOKENS = {
  access: { ...REGISTERED, sub: person.did, userId: person.id, client_id: 'app', aud: 'https://api.example/mcp', scope: 'openid', roles: ['user'] },
  client: { ...REGISTERED, sub: 'svc', client_id: 'svc', token_use: 'client', aud: 'brain', scope: 'brain:read' },
  delegated: { ...REGISTERED, sub: person.did, client_id: 'bff', act: { sub: 'bff' }, token_use: 'exchange', aud: 'brain', scope: 'brain:read' },
  session: { ...REGISTERED, sub: person.did, userId: person.id, token_use: 'session', aud: 'https://auth.example' },
  id: { ...REGISTERED, sub: person.did, email: person.email, aud: 'app', nonce: 'n' },
  logout: { ...REGISTERED, sub: person.did, aud: 'app', jti: 'j', events: { 'http://schemas.openid.net/event/backchannel-logout': {} } },
  event: { ...REGISTERED, sub: person.did, aud: ['rp'], jti: 'j', events: { 'https://schemas.openid.net/secevent/caep/event-type/session-revoked': {} } },
  demo: { ...REGISTERED, sub: persona.did, userId: persona.id, client_id: 'inite-rent', aud: 'inite-rent', scope: 'openid rent:read', demo: true },
} satisfies Record<string, Record<string, unknown>>;

const client = (clientId: string, over: Record<string, unknown> = {}) =>
  ({ clientId, isPublic: false, redirectUris: [], ...over }) as never;

function build(
  claims: Record<string, unknown> | null,
  opts: {
    mode?: string;
    suspended?: string[];
    users?: Array<Record<string, unknown>>;
    apiKey?: Record<string, unknown> | null;
  } = {},
) {
  const users = opts.users ?? [person, persona];
  const auth = {
    verifyToken: jest.fn(async () => {
      if (!claims) throw new Error('Invalid token');
      return claims;
    }),
  };
  const registry = {
    isClientSuspended: jest.fn(async (id: unknown) => (opts.suspended ?? []).includes(id as string)),
  };
  const apiKeys = { introspectionClaims: jest.fn().mockResolvedValue(opts.apiKey ?? null) };
  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id?: string; did?: string } }) =>
        users.find((u) => (where.id ? u.id === where.id : u.did === where.did)) ?? null,
      ),
    },
  };
  const metrics = { tokenIntrospections: { inc: jest.fn() } };
  const service = new TokenIntrospectionService(
    auth as never,
    registry as never,
    apiKeys as never,
    prisma as never,
    fakeSettings({ INTROSPECTION_CALLER_RULE_MODE: opts.mode }),
    metrics as never,
  );
  return { service, metrics, prisma };
}

const events: SecurityEventRecord[] = [];
beforeEach(() => {
  events.length = 0;
  resetSecurityEventSinks({ write: () => undefined });
  connectSecurityEventSinks({ count: (record) => void events.push(record) });
});
afterAll(() => resetSecurityEventSinks());

describe('the kind of a token, by its positive marks', () => {
  it.each(Object.entries(TOKENS))('%s', (kind, claims) => {
    expect(introspectedKind(claims)).toBe(kind);
  });

  it.each([
    ['a mark this server never writes', { ...TOKENS.client, token_use: 'other' }],
    ['a client mark with an actor', { ...TOKENS.client, act: { sub: 'x' } }],
    ['a client mark and no client', { ...REGISTERED, sub: 'svc', token_use: 'client' }],
    ['a client and nothing that says what it is', { ...REGISTERED, sub: 'svc', client_id: 'svc', aud: 'brain' }],
    ['a person, an audience and no client', { ...REGISTERED, sub: person.did, userId: person.id, aud: 'app' }],
  ])('%s is no kind at all', (_name, claims) => {
    expect(introspectedKind(claims)).toBe('unknown');
  });
});

describe('which kinds are ever active', () => {
  const callerOf = { access: 'app', client: 'svc', delegated: 'bff' } as const;

  it.each(['access', 'client', 'delegated'] as const)('%s: active for the client it was issued to', async (kind) => {
    const { service } = build(TOKENS[kind], { mode: 'enforce' });
    const answer = await service.introspect('a.b.c', client(callerOf[kind]));
    expect(answer).toMatchObject({ active: true, sub: TOKENS[kind].sub, token_type: 'Bearer' });
  });

  it.each(['session', 'id', 'logout', 'event', 'demo'] as const)(
    '%s: never active, whoever asks and in either mode',
    async (kind) => {
      const claims = TOKENS[kind] as Record<string, unknown>;
      const callers = ['app', 'inite-rent', 'rp', 'https://auth.example', String(claims.client_id)];
      for (const mode of ['observe', 'enforce']) {
        for (const caller of callers) {
          const { service } = build(claims, { mode });
          await expect(service.introspect('a.b.c', client(caller))).resolves.toEqual({ active: false });
        }
      }
      expect(events.every((e) => e.details?.verdict === 'kind_not_introspectable')).toBe(true);
      expect(events[0]?.details).toMatchObject({ result: 'inactive', issuedKind: kind });
    },
  );

  it('a token of a demo persona that does not say `demo` is the demo token all the same', async () => {
    const { demo: _demo, ...unmarked } = TOKENS.demo;
    const { service } = build(unmarked);
    await expect(service.introspect('a.b.c', client('inite-rent'))).resolves.toEqual({ active: false });
  });

  it('a string that is no token of this server and no API key is inactive', async () => {
    const { service } = build(null);
    await expect(service.introspect('nonsense', client('app'))).resolves.toEqual({ active: false });
    expect(events[0]?.details).toMatchObject({ verdict: 'not_recognised', issuedKind: 'unknown' });
  });

  it('an API key answers with its own claims', async () => {
    const key = { sub: 'did:key:k', aud: 'brain', client_id: 'brain', scope: 'brain:read', token_type: 'api_key' };
    const { service } = build(null, { apiKey: key });
    await expect(service.introspect('ik_x', client('brain'))).resolves.toEqual({ active: true, ...key });
    expect(events[0]?.details).toMatchObject({ verdict: 'active', issuedKind: 'api_key', audienceMatch: true });
  });
});

describe('what the answer says', () => {
  it('client_id is the client the token was issued to, and aud is its audience', async () => {
    const { service } = build(TOKENS.access);
    const answer = await service.introspect('a.b.c', client('app'));
    expect(answer).toMatchObject({
      active: true,
      client_id: 'app',
      aud: 'https://api.example/mcp',
      scope: 'openid',
      roles: ['user'],
    });
  });

  it('an exchanged demo token says `demo`', async () => {
    const { service } = build({ ...TOKENS.delegated, sub: persona.did, demo: true });
    await expect(service.introspect('a.b.c', client('brain'))).resolves.toMatchObject({
      active: true,
      demo: true,
    });
  });

  it('a key-bound token is a DPoP token and states its confirmation', async () => {
    const { service } = build({ ...TOKENS.client, cnf: { jkt: 'thumb' } });
    await expect(service.introspect('a.b.c', client('svc'))).resolves.toMatchObject({
      token_type: 'DPoP',
      cnf: { jkt: 'thumb' },
    });
  });
});

describe('a token that is no longer good', () => {
  it.each(['access', 'client', 'delegated'] as const)('%s of a suspended client is inactive', async (kind) => {
    const claims = TOKENS[kind];
    const { service } = build(claims, { suspended: [claims.client_id] });
    await expect(service.introspect('a.b.c', client('brain'))).resolves.toEqual({ active: false });
    expect(events[0]?.details).toMatchObject({ verdict: 'client_suspended' });
  });

  it.each([
    ['disabledAt', { disabledAt: new Date() }],
    ['the ban marker', { passwordHash: '!banned-x' }],
  ])('an access token of a disabled account (%s) is inactive', async (_name, state) => {
    const { service } = build(TOKENS.access, { users: [{ ...person, ...state }] });
    await expect(service.introspect('a.b.c', client('app'))).resolves.toEqual({ active: false });
    expect(events[0]?.details).toMatchObject({ verdict: 'account_disabled' });
  });

  it('an exchanged token on behalf of a disabled account is inactive', async () => {
    const { service } = build(TOKENS.delegated, { users: [{ ...person, disabledAt: new Date() }] });
    await expect(service.introspect('a.b.c', client('bff'))).resolves.toEqual({ active: false });
  });

  it('an access token of an account that no longer exists is inactive', async () => {
    const { service } = build(TOKENS.access, { users: [] });
    await expect(service.introspect('a.b.c', client('app'))).resolves.toEqual({ active: false });
    expect(events[0]?.details).toMatchObject({ verdict: 'account_missing' });
  });

  it('an exchanged client token names no account and needs none', async () => {
    const { service } = build({ ...TOKENS.delegated, sub: 'svc' }, { users: [] });
    await expect(service.introspect('a.b.c', client('bff'))).resolves.toMatchObject({ active: true });
  });
});

describe('the caller rule', () => {
  it('the token names the caller in aud: by client id, or by a URL on one of its own origins', () => {
    expect(callerMatch(client('brain'), TOKENS.client)).toEqual({ proven: true, audience: true, client: false });
    const rs = client('estate-api', { redirectUris: ['https://api.example/cb'] });
    expect(callerMatch(rs, TOKENS.access)).toEqual({ proven: true, audience: true, client: false });
    expect(callerMatch(client('other'), TOKENS.access)).toEqual({ proven: true, audience: false, client: false });
    expect(callerMatch(client('x'), { ...TOKENS.client, aud: ['a', 'x'] }).audience).toBe(true);
  });

  it('observe (the default): a caller the token does not name is answered as before, and it is recorded', async () => {
    for (const mode of [undefined, 'observe', 'nonsense']) {
      events.length = 0;
      const { service, metrics } = build(TOKENS.access, { mode });
      await expect(service.introspect('a.b.c', client('other'))).resolves.toMatchObject({
        active: true,
        client_id: 'app',
      });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'token.introspected',
        actorKind: 'machine',
        actorClientId: 'other',
        clientId: 'app',
        audience: 'https://api.example/mcp',
        subjectUserId: person.id,
        details: {
          result: 'active',
          verdict: 'active_caller_mismatch',
          issuedKind: 'access',
          issuedTo: 'app',
          callerClientId: 'other',
          audienceMatch: false,
          clientMatch: false,
          mode: 'observe',
        },
      });
      expect(metrics.tokenIntrospections.inc).toHaveBeenCalledWith({
        result: 'active',
        verdict: 'active_caller_mismatch',
        kind: 'access',
        caller: 'none',
        mode: 'observe',
      });
    }
  });

  it('enforce: the same caller is told the token is inactive, and nothing else', async () => {
    const { service, metrics } = build(TOKENS.access, { mode: 'enforce' });
    await expect(service.introspect('a.b.c', client('other'))).resolves.toEqual({ active: false });
    expect(events[0]?.details).toMatchObject({
      result: 'inactive',
      verdict: 'caller_mismatch',
      audienceMatch: false,
      clientMatch: false,
      mode: 'enforce',
    });
    expect(metrics.tokenIntrospections.inc).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'inactive', verdict: 'caller_mismatch', caller: 'none' }),
    );
  });

  it('enforce: the resource server and the client the token names are still answered', async () => {
    for (const caller of [client('brain'), client('svc')]) {
      const { service } = build(TOKENS.client, { mode: 'enforce' });
      await expect(service.introspect('a.b.c', caller)).resolves.toMatchObject({ active: true });
    }
    expect(events.map((e) => [e.details?.audienceMatch, e.details?.clientMatch])).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it('a public client proves nothing by naming itself: observed, and inactive under enforce', async () => {
    const pub = client('app', { isPublic: true });
    const observed = build(TOKENS.access);
    await expect(observed.service.introspect('a.b.c', pub)).resolves.toMatchObject({ active: true });
    expect(observed.metrics.tokenIntrospections.inc).toHaveBeenCalledWith(
      expect.objectContaining({ verdict: 'active_caller_mismatch', caller: 'unproven' }),
    );
    const enforced = build(TOKENS.access, { mode: 'enforce' });
    await expect(enforced.service.introspect('a.b.c', pub)).resolves.toEqual({ active: false });
  });

  it('the event never holds the token', async () => {
    const { service } = build(TOKENS.access);
    await service.introspect('eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln', client('app'));
    expect(JSON.stringify(events)).not.toContain('eyJ');
  });
});
