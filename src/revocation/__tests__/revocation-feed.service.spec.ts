import { RevocationFeedService } from '../revocation-feed.service';
import { memberOf, nbfClosing, nbfContinuing, revocationHash } from '../revocation-feed';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import type { RedisService } from '../../common/redis.service';
import type { PrismaService } from '../../prisma/prisma.service';

/**
 * The revocation feed: what Auth tells the resource servers so that a
 * disabled account, ended sessions and a suspended client stop working there
 * before the tokens expire. The list survives the loss of its Redis and
 * takes in a state written past the services that write it.
 */
type Keys = { values: string };

/** The four change-list methods of RedisService, in memory, with its semantics. */
function memoryRedis() {
  const strings = new Map<string, string>();
  const values = new Map<string, string>();
  const order = new Map<string, number>();
  let seq = 0;
  let down = false;
  const guard = () => {
    if (down) throw new Error('redis is down');
  };
  return {
    fail: (on: boolean) => (down = on),
    wipe: () => {
      strings.clear();
      values.clear();
      order.clear();
    },
    async get(key: string) {
      guard();
      return strings.get(key) ?? null;
    },
    async setIfAbsent(key: string, value: string) {
      guard();
      if (strings.has(key)) return false;
      strings.set(key, value);
      return true;
    },
    async changeAppend(
      _k: Keys,
      change: { member: string; nbf: number; value: Record<string, unknown> },
    ) {
      guard();
      const was = values.has(change.member)
        ? (JSON.parse(values.get(change.member)!) as { nbf: number }).nbf
        : 0;
      seq += 1;
      order.set(change.member, seq);
      values.set(
        change.member,
        JSON.stringify({ ...change.value, nbf: Math.max(was, change.nbf) }),
      );
      return seq;
    },
    async changesAfter(_k: Keys, range: { after: number; limit: number }) {
      guard();
      return [...order.entries()]
        .filter(([, s]) => s > range.after)
        .sort((a, b) => a[1] - b[1])
        .slice(0, range.limit)
        .map(([member, s]) => ({ member, seq: s, value: values.get(member) ?? null }));
    },
    async changeHas(_k: Keys, member: string) {
      return values.has(member);
    },
    async changeDrop(_k: Keys, members: string[]) {
      for (const m of members) {
        values.delete(m);
        order.delete(m);
      }
    },
  };
}

function build(
  db: { users?: Array<{ did: string | null }>; clients?: Array<{ clientId: string }> } = {},
) {
  const redis = memoryRedis();
  const prisma = {
    user: { findMany: jest.fn(async () => db.users ?? []) },
    oAuthClient: { findMany: jest.fn(async () => db.clients ?? []) },
  };
  const service = new RevocationFeedService(
    redis as unknown as RedisService,
    prisma as unknown as PrismaService,
    fakeSettings({}),
  );
  return { service, redis, prisma };
}

const NOW = 1_766_700_000_400;

describe('revocation feed', () => {
  it('a disabled account is listed by hash, behind the second after now', async () => {
    const { service } = build();
    expect(await service.accountDisabled('did:key:u1', NOW)).toBe(true);
    const page = await service.read();
    expect(page.entries).toEqual([
      {
        k: 'sub',
        h: revocationHash('sub', 'did:key:u1'),
        nbf: nbfClosing(NOW),
        reason: 'account_disabled',
      },
    ]);
    expect(nbfClosing(NOW)).toBe(1_766_700_001);
    expect(JSON.stringify(page)).not.toContain('did:key:u1');
  });

  it('ended sessions are listed at this second: the sign-in that follows is not behind it', async () => {
    const { service } = build();
    await service.sessionsEnded('did:key:u1', NOW);
    expect((await service.read()).entries[0]).toMatchObject({
      nbf: 1_766_700_000,
      reason: 'sessions_ended',
    });
    expect(nbfContinuing(NOW)).toBe(1_766_700_000);
  });

  it('a suspended client is listed as a client', async () => {
    const { service } = build();
    await service.clientSuspended('inite-x', NOW);
    expect((await service.read()).entries[0]).toMatchObject({
      k: 'client',
      h: revocationHash('client', 'inite-x'),
      reason: 'client_suspended',
    });
  });

  it('a mark never moves back: sessions ended after a disable do not reopen the earlier second', async () => {
    const { service } = build();
    await service.accountDisabled('did:key:u1', NOW);
    await service.sessionsEnded('did:key:u1', NOW - 5000);
    const [entry] = (await service.read()).entries;
    expect(entry?.nbf).toBe(nbfClosing(NOW));
  });

  it('a reader with a cursor gets only what changed since, and its settings every time', async () => {
    const { service } = build();
    await service.accountDisabled('did:key:u1', NOW);
    const first = await service.read();
    expect(first).toMatchObject({
      reset: true,
      more: false,
      poll_seconds: 5,
      fail_closed_after_seconds: 60,
    });

    expect(await service.read(first.cursor)).toMatchObject({
      reset: false,
      entries: [],
      cursor: first.cursor,
    });

    await service.accountDisabled('did:key:u2', NOW);
    const next = await service.read(first.cursor);
    expect(next.entries.map((e) => e.h)).toEqual([revocationHash('sub', 'did:key:u2')]);
    expect(next.reset).toBe(false);
  });

  it('a cursor of another epoch, or a malformed one, is answered from the start', async () => {
    const { service } = build();
    await service.accountDisabled('did:key:u1', NOW);
    for (const since of ['otherepoch.7', 'nonsense', '']) {
      expect(await service.read(since)).toMatchObject({
        reset: true,
        entries: [expect.anything()],
      });
    }
  });

  it('a list lost with its Redis is rebuilt from the database under a new epoch', async () => {
    const { service, redis } = build({
      users: [{ did: 'did:key:banned' }, { did: null }],
      clients: [{ clientId: 'suspended-app' }],
    });
    const before = await service.read();
    redis.wipe();
    const after = await service.read(before.cursor);
    expect(after.epoch).not.toBe(before.epoch);
    expect(after.reset).toBe(true);
    expect(after.entries.map((e) => `${e.k}:${e.h}`).sort()).toEqual(
      [memberOf('sub', 'did:key:banned'), memberOf('client', 'suspended-app')].sort(),
    );
    // Refused as of now: nothing was issued to either since the state was set.
    expect(after.entries.every((e) => e.nbf > Date.now() / 1000)).toBe(true);
  });

  it('reconcile lists a state the services did not write, once', async () => {
    const { service, prisma } = build({ users: [{ did: 'did:key:by-sql' }] });
    await service.read();
    prisma.user.findMany.mockClear();
    // The epoch read above already took the rows in; a row that appears later:
    const late = build();
    await late.service.read();
    late.prisma.user.findMany.mockResolvedValue([{ did: 'did:key:by-sql' }] as never);
    expect(await late.service.reconcile()).toBe(1);
    expect(await late.service.reconcile()).toBe(0);
    expect((await late.service.read()).entries).toHaveLength(1);
    expect(late.prisma.user.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { disabledAt: { gte: expect.any(Date), lte: expect.any(Date) } },
      }),
    );
  });

  it('a write that fails is reported, never thrown: the change of state stands', async () => {
    const { service, redis } = build();
    redis.fail(true);
    await expect(service.accountDisabled('did:key:u1', NOW)).resolves.toBe(false);
    await expect(service.reconcile()).resolves.toBe(0);
  });

  it('nothing is written for an account without a DID', async () => {
    const { service } = build();
    expect(await service.accountDisabled(null)).toBe(false);
    expect((await service.read()).entries).toEqual([]);
  });

  it('prune drops what is older than the retention, and nothing else', async () => {
    const { service } = build();
    await service.accountDisabled('did:key:old', NOW - 401 * 86_400_000);
    await service.accountDisabled('did:key:new', NOW);
    expect(await service.prune(NOW)).toBe(1);
    expect((await service.read()).entries.map((e) => e.h)).toEqual([
      revocationHash('sub', 'did:key:new'),
    ]);
  });
});
