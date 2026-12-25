import {
  describeEntry,
  keptBecause,
  prunePlan,
  type PruneStore,
  removeUnused,
  type StoredClient,
} from '../prune';

/**
 * clients-prune removes only a client nobody ever used. The property that
 * matters: a client with any consent, token, code, agent or successful event
 * is never removed, and neither is one an operator manages.
 */

const client = (clientId: string, over: Partial<StoredClient> = {}): StoredClient => ({
  clientId,
  name: clientId,
  createdAt: new Date('2026-12-20T00:00:00Z'),
  firstParty: false,
  machineOperator: false,
  operatorClaims: false,
  customerLane: false,
  companyId: null,
  isPublic: true,
  tokenEndpointAuthMethod: 'none',
  ...over,
});

type Table =
  | 'oAuthConsent'
  | 'refreshToken'
  | 'authorizationCode'
  | 'agent'
  | 'deviceAuthorization'
  | 'securityEvent'
  | 'oAuthAuditLog';

function store(clients: StoredClient[], used: Partial<Record<Table, string[]>> = {}) {
  const rows = new Map(clients.map((c) => [c.clientId, c]));
  const has = (table: Table, clientId: string) => (used[table] ?? []).includes(clientId);
  const counter = (table: Table) => ({
    count: jest.fn(
      ({
        where,
      }: {
        where: {
          clientId?: string;
          OR?: Array<{ clientId?: string }>;
          outcome?: string;
          success?: boolean;
        };
      }) => {
        const id = where.clientId ?? where.OR?.[0]?.clientId ?? '';
        return Promise.resolve(has(table, id) ? 1 : 0);
      },
    ),
  });
  const db = {
    oAuthClient: {
      findMany: jest.fn(
        ({ where }: { where: { OR: Array<{ clientId: { startsWith: string } }> } }) =>
          Promise.resolve(
            [...rows.values()].filter((c) =>
              where.OR.some((o) => c.clientId.startsWith(o.clientId.startsWith)),
            ),
          ),
      ),
      // The relation filters of the real statement: `none` of each kind of use.
      deleteMany: jest.fn(
        ({ where }: { where: Record<string, unknown> & { clientId: string } }) => {
          const row = rows.get(where.clientId);
          const relations: Array<[string, Table]> = [
            ['consents', 'oAuthConsent'],
            ['refreshTokens', 'refreshToken'],
            ['authorizationCodes', 'authorizationCode'],
            ['agents', 'agent'],
          ];
          const unused = relations.every(
            ([relation, table]) => where[relation] && !has(table, where.clientId),
          );
          const plain =
            !!row && !row.firstParty && row.isPublic && row.tokenEndpointAuthMethod === 'none';
          if (!unused || !plain || where.firstParty !== false || where.isPublic !== true)
            return Promise.resolve({ count: 0 });
          rows.delete(where.clientId);
          return Promise.resolve({ count: 1 });
        },
      ),
    },
    oAuthConsent: counter('oAuthConsent'),
    refreshToken: counter('refreshToken'),
    authorizationCode: counter('authorizationCode'),
    agent: counter('agent'),
    deviceAuthorization: counter('deviceAuthorization'),
    securityEvent: counter('securityEvent'),
    oAuthAuditLog: counter('oAuthAuditLog'),
  };
  return { db: db as unknown as PruneStore, rows, used, raw: db };
}

const PROBE = 'https://abc123.catcher.example/probe';
const APPROVED = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const managed = new Set(['inite-rent']);

describe('clients-prune', () => {
  it('lists the URL clients and the named prefixes, and nothing else', async () => {
    const { db } = store([
      client(PROBE),
      client('test-flow-1'),
      client('inite-rent', { firstParty: true }),
      client('dcr_abc'),
    ]);
    const urlsOnly = await prunePlan(db, { managed });
    expect(urlsOnly.map((e) => e.client.clientId)).toEqual([PROBE]);
    const withPrefix = await prunePlan(db, { managed, prefixes: ['test-flow-', ''] });
    expect(withPrefix.map((e) => e.client.clientId)).toEqual([PROBE, 'test-flow-1']);
  });

  it('a client nobody used may be removed; one with any use is kept, and says why', async () => {
    const { db } = store([client(PROBE), client(APPROVED)], { oAuthConsent: [APPROVED] });
    const plan = await prunePlan(db, { managed });
    expect(plan.find((e) => e.client.clientId === PROBE)?.kept).toEqual([]);
    expect(plan.find((e) => e.client.clientId === APPROVED)?.kept).toEqual(['1 consents']);
    expect(describeEntry(plan[0]!)).toMatch(
      /^remove \(never used\) {2}https:\/\/abc123\.catcher\.example\/probe/,
    );
    expect(describeEntry(plan[1]!)).toMatch(/^keep {3}\(1 consents\)/);
  });

  it.each<[Table, string]>([
    ['oAuthConsent', 'consents'],
    ['refreshToken', 'refreshTokens'],
    ['authorizationCode', 'authorizationCodes'],
    ['agent', 'agents'],
    ['deviceAuthorization', 'deviceAuthorizations'],
    ['securityEvent', 'events'],
    ['oAuthAuditLog', 'events'],
  ])('a row in %s keeps the client', async (table, what) => {
    const { db } = store([client(PROBE)], { [table]: [PROBE] });
    const [entry] = await prunePlan(db, { managed });
    expect(entry?.kept).toEqual([`1 ${what}`]);
  });

  it('only successful events count as use: a refusal that names a client is not one', async () => {
    const { db, raw } = store([client(PROBE)]);
    await prunePlan(db, { managed });
    expect(raw.securityEvent.count).toHaveBeenCalledWith({
      where: { outcome: 'success', OR: [{ clientId: PROBE }, { actorClientId: PROBE }] },
    });
    expect(raw.oAuthAuditLog.count).toHaveBeenCalledWith({
      where: { clientId: PROBE, success: true },
    });
  });

  it.each([
    [{ firstParty: true }, 'first-party'],
    [{ machineOperator: true }, 'holds operator power'],
    [{ operatorClaims: true }, 'holds operator power'],
    [{ customerLane: true }, 'bound to a company'],
    [{ companyId: 'acme' }, 'bound to a company'],
    [{ isPublic: false }, 'has a credential'],
    [{ tokenEndpointAuthMethod: 'client_secret_post' }, 'has a credential'],
  ])('an unused client with %j is kept: %s', (over, why) => {
    const none = {
      consents: 0,
      refreshTokens: 0,
      authorizationCodes: 0,
      agents: 0,
      deviceAuthorizations: 0,
      events: 0,
    };
    expect(keptBecause(client('test-flow-1', over), none, managed)).toEqual([why]);
  });

  it('a client a manifest manages is kept even when unused', () => {
    const none = {
      consents: 0,
      refreshTokens: 0,
      authorizationCodes: 0,
      agents: 0,
      deviceAuthorizations: 0,
      events: 0,
    };
    expect(keptBecause(client('inite-rent'), none, managed)).toEqual([
      'managed by a manifest in clients/',
    ]);
  });

  it('the delete repeats the condition: a client approved since the listing stays', async () => {
    const { db, rows, used } = store([client(PROBE), client(APPROVED)]);
    const plan = await prunePlan(db, { managed });
    expect(plan.every((e) => e.kept.length === 0)).toBe(true);
    // A person approves one of them between the listing and the delete.
    used.refreshToken = [APPROVED];
    await expect(removeUnused(db, APPROVED)).resolves.toBe(false);
    await expect(removeUnused(db, PROBE)).resolves.toBe(true);
    expect([...rows.keys()]).toEqual([APPROVED]);
  });

  it('the delete never matches a first-party client or one with a credential, whatever the plan said', async () => {
    const { db, rows } = store([
      client('https://own.example/app', { firstParty: true }),
      client('https://secret.example/app', { isPublic: false }),
    ]);
    await expect(removeUnused(db, 'https://own.example/app')).resolves.toBe(false);
    await expect(removeUnused(db, 'https://secret.example/app')).resolves.toBe(false);
    expect(rows.size).toBe(2);
  });
});
