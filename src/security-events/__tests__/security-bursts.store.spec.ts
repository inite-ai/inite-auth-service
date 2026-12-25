import type { Prisma } from '@prisma/client';
import {
  ATTEMPT_EVENT_NAMES,
  REFUSAL_EVENT_NAMES,
  REFUSED_ATTEMPT_EVENT_NAMES,
  SECURITY_EVENTS,
} from '../catalogue';
import { SecurityBurstsStore } from '../security-bursts.store';

/**
 * The statements the burst questions send. What they answer on real rows is
 * proved against Postgres (test/e2e/security-bursts.e2e-spec.ts); here: each
 * one is bounded by time and names its events, so it stays on the indexes of
 * `security_events`, and what a caller passes is a parameter, never text.
 */
describe('the burst queries', () => {
  const since = new Date('2026-12-24T11:00:00Z');
  const scope = { since, limit: 20, min: 3 };

  const setup = (rows: unknown[] = []) => {
    const $queryRaw = jest.fn().mockResolvedValue(rows);
    return { $queryRaw, store: new SecurityBurstsStore({ $queryRaw } as never) };
  };
  const sent = (mock: jest.Mock): Prisma.Sql => mock.mock.calls[0][0] as Prisma.Sql;

  const ask: Array<[string, (store: SecurityBurstsStore) => Promise<unknown>]> = [
    ['sources by network', (s) => s.sources('network', scope)],
    ['sources by address', (s) => s.sources('address', scope)],
    ['mailboxes', (s) => s.mailboxes(scope)],
    ['new accounts', (s) => s.newAccounts({ ...scope, createdSince: since })],
    ['accounts', (s) => s.accounts(scope)],
    ['limit hits', (s) => s.limitHits({ ...scope, buckets: ['email-change:daily'] })],
    [
      'admin refusals',
      (s) =>
        s.adminRefusals({
          ...scope,
          like: '% /v1/admin/%',
          probes: ['GET /v1/admin/stats'],
          writes: ['PUT /v1/admin/users/:userId/roles'],
        }),
    ],
    ['breakdown', (s) => s.breakdown(scope)],
    ['sign-ups', (s) => s.signups(since)],
  ];

  it.each(ask)('%s: bounded by time, names its events, and passes values as parameters', async (_n, run) => {
    const { store, $queryRaw } = setup();
    await run(store);
    const { sql, values } = sent($queryRaw);
    expect(sql).toMatch(/ts >= \?/);
    expect(sql).toMatch(/event (IN \(|= ')/);
    expect(values).toContain(since);
    // Nothing a caller chose is written into the statement.
    expect(sql).not.toContain(since.toISOString());
    expect(sql).not.toMatch(/LIMIT \d/);
  });

  it('counts refused attempts for sources and accounts, every attempt for a mailbox', async () => {
    const a = setup();
    await a.store.sources('network', scope);
    expect(sent(a.$queryRaw).values).toEqual(expect.arrayContaining(REFUSED_ATTEMPT_EVENT_NAMES));
    expect(sent(a.$queryRaw).values).not.toContain('signin.succeeded');
    const b = setup();
    await b.store.mailboxes(scope);
    expect(sent(b.$queryRaw).values).toEqual(expect.arrayContaining(ATTEMPT_EVENT_NAMES));
    const c = setup();
    await c.store.breakdown(scope);
    expect(sent(c.$queryRaw).values).toEqual(expect.arrayContaining(REFUSAL_EVENT_NAMES));
  });

  it('the event sets come from the catalogue, and an alert is never counted as a refusal', () => {
    expect(REFUSED_ATTEMPT_EVENT_NAMES).toEqual(
      expect.arrayContaining(['signin.refused', 'signup.refused', 'password_reset.refused']),
    );
    for (const name of REFUSED_ATTEMPT_EVENT_NAMES) {
      expect(SECURITY_EVENTS[name]).toMatchObject({ attempt: true });
      expect(SECURITY_EVENTS[name].outcome).not.toBe('success');
    }
    expect(REFUSAL_EVENT_NAMES).toContain('token.refused');
    expect(REFUSAL_EVENT_NAMES).not.toContain('security.alert');
    expect(ATTEMPT_EVENT_NAMES).not.toContain('security.alert');
  });

  it('groups sources by the network or by the address, by a column name of its own', async () => {
    const net = setup();
    await net.store.sources('network', scope);
    expect(sent(net.$queryRaw).sql).toContain('"ipNet" AS "source"');
    const one = setup();
    await one.store.sources('address', scope);
    expect(sent(one.$queryRaw).sql).toContain('ip AS "source"');
  });

  it('no sign-up at all is zeros, not nothing', async () => {
    const { store } = setup([]);
    expect(await store.signups(since)).toEqual({ addresses: 0, networks: 0, attempts: 0, created: 0 });
  });
});
