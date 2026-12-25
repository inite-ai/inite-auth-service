import {
  createRevocationReader,
  revocationHash,
  type RevocationEntry,
  type StaleFeed,
} from '../revocation';
import vectors from '../revocation.vectors.json';

/**
 * The reading side of the revocation feed: a token signed before its
 * subject's or client's mark is refused within two poll intervals of the
 * mark appearing, and an unreachable feed fails open for an ordinary check
 * and closed, after the grace, for a sensitive one.
 */
const ISSUER = 'https://auth.test';

async function entry(k: 'sub' | 'client', id: string, nbf: number): Promise<RevocationEntry> {
  return { k, h: await revocationHash(k, id), nbf };
}

function feed() {
  const state = {
    up: true,
    status: 200,
    entries: [] as RevocationEntry[],
    calls: [] as string[],
    headers: [] as Array<Record<string, string>>,
    page: {} as Record<string, unknown>,
  };
  const fetchFn = (async (url: string, init?: { headers?: Record<string, string> }) => {
    state.calls.push(String(url));
    state.headers.push(init?.headers ?? {});
    if (!state.up) throw new TypeError('fetch failed');
    if (state.status !== 200) return new Response('{}', { status: state.status });
    const since = new URL(String(url)).searchParams.get('since');
    const from = since ? Number(since.split('.')[1]) : 0;
    return Response.json({
      epoch: 'epoch0001',
      cursor: `epoch0001.${state.entries.length}`,
      reset: from === 0,
      more: false,
      poll_seconds: 5,
      fail_closed_after_seconds: 60,
      entries: state.entries.slice(from),
      ...state.page,
    });
  }) as unknown as typeof fetch;
  return { state, fetchFn };
}

function reader(over: { credentials?: { clientId: string; clientSecret: string } } = {}) {
  const { state, fetchFn } = feed();
  const clock = { ms: 1_000_000_000 };
  const stale: StaleFeed[] = [];
  const r = createRevocationReader({
    issuer: `${ISSUER}/`,
    fetch: fetchFn,
    now: () => clock.ms,
    onStale: (s) => stale.push(s),
    ...over,
  });
  return { r, state, clock, stale };
}

describe('revocation vectors', () => {
  it.each(vectors.hashes)('hashes $kind:$identifier', async ({ kind, identifier, hash }) => {
    expect(await revocationHash(kind as 'sub' | 'client', identifier)).toBe(hash);
  });

  it.each(vectors.cases)('$name', async ({ claims, refused }) => {
    const { r, state } = reader();
    state.entries = await Promise.all(
      vectors.entries.map((e) => entry(e.kind as 'sub' | 'client', e.identifier, e.nbf)),
    );
    expect((await r.check(claims)).refused).toBe(refused);
  });
});

describe('revocation reader freshness', () => {
  it('asks <issuer>/v1/oauth/revocations, then only for what changed', async () => {
    const { r, state, clock } = reader();
    await r.check({ sub: 'a', iat: 1 });
    clock.ms += 11_000;
    await r.check({ sub: 'a', iat: 1 });
    expect(state.calls).toEqual([
      `${ISSUER}/v1/oauth/revocations`,
      `${ISSUER}/v1/oauth/revocations?since=epoch0001.0`,
    ]);
  });

  it('does not ask again inside the poll interval', async () => {
    const { r, state, clock } = reader();
    await r.check({ sub: 'a', iat: 1 });
    clock.ms += 4_000;
    await r.check({ sub: 'a', iat: 1 });
    expect(state.calls).toHaveLength(1);
  });

  it('past one interval a check starts a refresh without waiting for it', async () => {
    const { r, state, clock } = reader();
    await r.check({ sub: 'did:key:u', iat: 100 });
    state.entries = [await entry('sub', 'did:key:u', 200)];
    clock.ms += 6_000;
    await r.check({ sub: 'did:key:u', iat: 100 });
    await r.refresh();
    expect(state.calls.length).toBeGreaterThanOrEqual(2);
    expect((await r.check({ sub: 'did:key:u', iat: 100 })).refused).toBe(true);
  });

  it('a mark made at Auth refuses the token within two poll intervals', async () => {
    const { r, state, clock } = reader();
    await r.check({ sub: 'did:key:u', iat: 100 });
    state.entries = [await entry('sub', 'did:key:u', 200)];
    clock.ms += 10_001;
    expect(await r.check({ sub: 'did:key:u', iat: 100 })).toEqual({
      refused: true,
      why: 'revoked',
      stale: false,
    });
  });

  it('a reset page replaces the list; an entry never moves back', async () => {
    const { r, state, clock } = reader();
    state.entries = [await entry('sub', 'did:key:u', 200)];
    await r.check({ sub: 'x', iat: 1 });
    state.entries = [await entry('sub', 'did:key:u', 200), await entry('sub', 'did:key:u', 150)];
    clock.ms += 11_000;
    expect((await r.check({ sub: 'did:key:u', iat: 180 })).refused).toBe(true);
    state.entries = [];
    state.page = { epoch: 'epoch0002', cursor: 'epoch0002.0', reset: true };
    clock.ms += 11_000;
    expect((await r.check({ sub: 'did:key:u', iat: 180 })).refused).toBe(false);
  });

  it('note() applies a pushed event at once', async () => {
    const { r } = reader();
    await r.check({ sub: 'did:key:u', iat: 100 });
    await r.note('sub', 'did:key:u', 200);
    expect((await r.check({ sub: 'did:key:u', iat: 100 })).refused).toBe(true);
  });

  it('sends client credentials as HTTP Basic when it has them', async () => {
    const { r, state } = reader({
      credentials: { clientId: 'inite-rent', clientSecret: 's e:cret' },
    });
    await r.refresh();
    expect(state.headers[0]?.Authorization).toBe(`Basic ${btoa('inite-rent:s%20e%3Acret')}`);
  });
});

describe('revocation reader with the feed unreachable', () => {
  it('an ordinary check stays open on the last list, and says so', async () => {
    const { r, state, clock, stale } = reader();
    state.entries = [await entry('sub', 'did:key:gone', 200)];
    await r.check({ sub: 'a', iat: 1 });
    state.up = false;
    clock.ms += 3_600_000;
    expect(await r.check({ sub: 'did:key:fine', iat: 100 })).toEqual({
      refused: false,
      stale: true,
    });
    // What was already known is still refused.
    expect((await r.check({ sub: 'did:key:gone', iat: 100 })).why).toBe('revoked');
    expect(stale[0]).toMatchObject({ closed: false, cause: 'network' });
  });

  it('a sensitive check stays open for the grace, then is refused until the feed answers', async () => {
    const { r, state, clock, stale } = reader();
    await r.check({ sub: 'a', iat: 1 });
    state.up = false;

    clock.ms += 30_000;
    expect((await r.check({ sub: 'a', iat: 1 }, { sensitive: true })).refused).toBe(false);

    clock.ms += 31_000;
    expect(await r.check({ sub: 'a', iat: 1 }, { sensitive: true })).toEqual({
      refused: true,
      why: 'feed_unavailable',
      stale: true,
    });
    expect(stale[stale.length - 1]).toMatchObject({ closed: true });
    // The same moment, an ordinary check: open.
    expect((await r.check({ sub: 'a', iat: 1 })).refused).toBe(false);

    state.up = true;
    clock.ms += 5_001;
    expect(await r.check({ sub: 'a', iat: 1 }, { sensitive: true })).toEqual({
      refused: false,
      stale: false,
    });
  });

  it('a process that never read the list counts the grace from its first attempt', async () => {
    const { r, state, clock } = reader();
    state.up = false;
    expect(await r.check({ sub: 'a', iat: 1 }, { sensitive: true })).toEqual({
      refused: false,
      stale: true,
    });
    clock.ms += 61_000;
    expect((await r.check({ sub: 'a', iat: 1 }, { sensitive: true })).why).toBe('feed_unavailable');
  });

  it('a refusal by the feed (401) is an unreachable feed', async () => {
    const { r, state, stale } = reader();
    state.status = 401;
    expect((await r.check({ sub: 'a', iat: 1 })).stale).toBe(true);
    expect(stale[0]?.cause).toBe('HTTP 401');
  });

  it('an issuer with no feed (404) never closes a sensitive check, and is reported', async () => {
    const { r, state, clock, stale } = reader();
    state.status = 404;
    await r.check({ sub: 'a', iat: 1 }, { sensitive: true });
    clock.ms += 3_600_000;
    expect(await r.check({ sub: 'a', iat: 1 }, { sensitive: true })).toEqual({
      refused: false,
      stale: true,
    });
    expect(stale[stale.length - 1]).toMatchObject({ closed: false, cause: 'HTTP 404' });
    // The same hour of a feed that exists and fails: closed.
    state.status = 503;
    clock.ms += 5_001;
    expect((await r.check({ sub: 'a', iat: 1 }, { sensitive: true })).why).toBe('feed_unavailable');
  });

  it('asks a failing feed once per poll interval, not once per request', async () => {
    const { r, state, clock } = reader();
    state.up = false;
    await r.check({ sub: 'a', iat: 1 });
    await r.check({ sub: 'a', iat: 1 });
    clock.ms += 1_000;
    await r.check({ sub: 'a', iat: 1 });
    expect(state.calls).toHaveLength(1);
    clock.ms += 5_000;
    await r.check({ sub: 'a', iat: 1 });
    expect(state.calls).toHaveLength(2);
  });
});
