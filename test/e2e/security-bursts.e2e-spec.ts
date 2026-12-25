import { randomBytes, randomInt } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import Redis from 'ioredis';
import { fakeSettings } from '../../src/common/settings/settings.test-fixture';
import { RedisService } from '../../src/common/redis.service';
import { connectSecurityEventSinks } from '../../src/security-events/emit';
import { AccountStateService } from '../../src/account/account-state.service';
import { AccountAutoSuspension } from '../../src/security-events/account-auto-suspension';
import { SecurityAlertsEvaluator } from '../../src/security-events/security-alerts.evaluator';
import { SecurityBurstsStore } from '../../src/security-events/security-bursts.store';
import { SecurityEventsService } from '../../src/security-events/security-events.service';
import { SecurityEventsStore } from '../../src/security-events/security-events.store';
import { closeDb, db } from './support/db';
import { E2E_REDIS_HOST, E2E_REDIS_PASSWORD, E2E_REDIS_PORT } from './support/env';
import {
  login,
  refresh,
  register,
  signedInPerson,
  tokensForNewPerson,
  unique,
  type Person,
} from './support/flows';
import { Visitor, type Reply } from './support/http';

afterAll(closeDb);

const BURSTS = '/v1/admin/security-events/bursts';
const ROUTES = ['sources', 'mailboxes', 'new-accounts', 'accounts', 'breakdown'].map(
  (name) => `${BURSTS}/${name}`,
);
const password = (): string => `E2e-${randomBytes(18).toString('base64url')}`;
const hash = (): string => randomBytes(16).toString('hex');
/** A /24 of 100.64.0.0/10 (RFC 6598, never routed): no Visitor has an address there (theirs are in 198.18.0.0/15). */
const network = (): string => `100.${64 + randomInt(64)}.${randomInt(256)}`;

type Rows = Array<Record<string, unknown>>;
const rowsOf = (reply: Reply): Rows => (reply.body as { rows: Rows }).rows;

/** A person whose own row says what an admin guard reads, signed in again so the token is fresh. */
async function personWith(metadata: Prisma.InputJsonObject): Promise<string> {
  const person = await signedInPerson(new Visitor());
  await db().user.update({ where: { id: person.userId }, data: { metadata } });
  return login(new Visitor(), person);
}

interface Seed {
  event?: string;
  outcome?: string;
  ip: string;
  ipNet: string;
  subjectUserId?: string | null;
  identifierHash?: string;
  door?: string;
  reason?: string;
  ts?: Date;
}

/** Rows as the emitter writes them, for shapes the HTTP surface cannot make quickly (many networks, IPv6, age). */
async function seed(rows: Seed[]): Promise<void> {
  await db().securityEvent.createMany({
    data: rows.map((row) => ({
      event: row.event ?? 'signin.refused',
      outcome: row.outcome ?? 'refused',
      reason: row.reason ?? (row.outcome === 'success' ? null : 'bad_credentials'),
      door: row.door ?? 'password',
      actorKind: 'anonymous',
      subjectUserId: row.subjectUserId ?? null,
      ip: row.ip,
      ipNet: row.ipNet,
      ts: row.ts ?? new Date(),
      details: row.identifierHash
        ? { identifierHash: row.identifierHash, identifierKind: 'email', emailDomain: 'seeded.e2e.test' }
        : undefined,
    })),
  });
}

/** `count` rows from `addresses` distinct addresses of one /24. */
const fromNetwork = (net: string, count: number, addresses: number, more: Partial<Seed> = {}): Seed[] =>
  Array.from({ length: count }, (_, i) => ({
    ip: `${net}.${1 + (i % addresses)}`,
    ipNet: `${net}.0/24`,
    ...more,
  }));

/** A wrong password for an address, from `count` visitors: one address each. */
async function wrongPasswords(email: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const res = await new Visitor().post('/v1/auth/password/login', {
      json: { email, password: password() },
    });
    expect(res.status).toBe(401);
  }
}

/** A read of a burst route, repeated until `found` is satisfied: the table is written after the answer. */
async function eventually(
  ask: () => Promise<Reply>,
  found: (rows: Rows) => Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const reply = await ask();
    expect(reply.status).toBe(200);
    const row = found(rowsOf(reply));
    if (row) return row;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the row did not appear');
}

describe('the burst questions are for platform operators', () => {
  let operator: string;
  beforeAll(async () => {
    operator = await personWith({ roles: ['superadmin'] });
  });

  it('nobody without a sign-in, no ordinary person and no tenant admin is answered', async () => {
    const ordinary = (await signedInPerson(new Visitor())).accessToken;
    const tenantAdmin = await personWith({ isAdmin: true, companyId: `tenant-${unique()}` });
    for (const route of ROUTES) {
      const anonymous = await new Visitor().get(route);
      expect([route, anonymous.status]).toEqual([route, 401]);
      const person = await new Visitor().get(route, { bearer: ordinary });
      expect([route, person.status]).toEqual([route, 403]);
      const scoped = await new Visitor().get(route, { bearer: tenantAdmin });
      expect([route, scoped.status]).toEqual([route, 403]);
      for (const refused of [anonymous, person, scoped]) {
        expect(JSON.stringify(refused.body)).not.toContain('rows');
      }
    }
  });

  it('a platform operator is answered on every route', async () => {
    for (const route of ROUTES) {
      const reply = await new Visitor().get(route, { bearer: operator });
      expect([route, reply.status]).toEqual([route, 200]);
      expect(Array.isArray(rowsOf(reply))).toBe(true);
      expect(typeof (reply.body as { since: string }).since).toBe('string');
    }
  });

  it('a window, a limit or a kind of source that is not one is a 400, with nothing read', async () => {
    for (const query of [{ window: '8d' }, { window: 'x' }, { limit: '1000' }, { min: '0' }]) {
      const reply = await new Visitor().get(`${BURSTS}/accounts`, { bearer: operator, query });
      expect([query, reply.status]).toEqual([query, 400]);
      expect(reply.contentType).toBe('application/problem+json');
    }
    const by = await new Visitor().get(`${BURSTS}/sources`, { bearer: operator, query: { by: 'x' } });
    expect(by.status).toBe(400);
  });
});

describe('what the burst questions answer', () => {
  let operator: string;
  const ask = (name: string, query: Record<string, string> = {}): Promise<Reply> =>
    new Visitor().get(`${BURSTS}/${name}`, {
      bearer: operator,
      query: { window: '10m', limit: '100', ...query },
    });

  beforeAll(async () => {
    operator = await personWith({ roles: ['superadmin'] });
  });

  it('wrong passwords from several addresses: the account, and its mailbox by hash and domain', async () => {
    const person: Person = await signedInPerson(new Visitor());
    await wrongPasswords(person.email, 4);

    const account = await eventually(
      () => ask('accounts', { min: '4' }),
      (rows) => rows.find((r) => r.subjectUserId === person.userId),
    );
    expect(account).toMatchObject({ refused: 4, doors: ['password'], reasons: ['bad_credentials'] });
    // Four visitors; two of them may by chance have drawn one address or one /24.
    expect(account.addresses).toBeGreaterThanOrEqual(3);
    expect(account.networks).toBeGreaterThanOrEqual(2);

    const mailbox = await eventually(
      () => ask('mailboxes', { min: '3' }),
      (rows) => rows.find((r) => r.subjectUserId === person.userId && r.refused === 4),
    );
    expect(mailbox).toMatchObject({
      identifierHash: expect.stringMatching(/^[0-9a-f]{32}$/),
      identifierKind: 'email',
      emailDomain: person.email.split('@')[1],
      refused: 4,
    });
    expect(mailbox.addresses).toBeGreaterThanOrEqual(3);
    // The mailbox is a hash and a domain: the address is in no answer.
    for (const name of ['accounts', 'mailboxes', 'sources', 'breakdown']) {
      expect(JSON.stringify((await ask(name)).body)).not.toContain(person.email);
    }
  });

  it('a mailbox nobody has, tried from several addresses, is listed without an account', async () => {
    const domain = `${unique()}.e2e.test`;
    await wrongPasswords(`nobody-${unique()}@${domain}`, 3);
    const mailbox = await eventually(
      () => ask('mailboxes', { min: '2' }),
      (rows) => rows.find((r) => r.emailDomain === domain && r.attempts === 3),
    );
    expect(mailbox).toMatchObject({ subjectUserId: null, attempts: 3, refused: 3 });
    expect(mailbox.addresses).toBeGreaterThanOrEqual(2);
    // Under the minimum it is not listed.
    expect(rowsOf(await ask('mailboxes', { min: '4' })).find((r) => r.emailDomain === domain)).toBeUndefined();
  });

  it('sources: a network by its refused attempts, and each of its addresses', async () => {
    const net = network();
    const target = hash();
    await seed(fromNetwork(net, 40, 5, { identifierHash: target }));
    // Let through, and so not counted here.
    await seed(fromNetwork(net, 7, 5, { event: 'signin.succeeded', outcome: 'success' }));

    const byNetwork = rowsOf(await ask('sources')).find((r) => r.source === `${net}.0/24`);
    expect(byNetwork).toMatchObject({ refused: 40, addresses: 5, identifiers: 1, accounts: 0 });
    const byAddress = rowsOf(await ask('sources', { by: 'address' })).filter((r) =>
      String(r.source).startsWith(`${net}.`),
    );
    expect(byAddress.map((r) => r.refused)).toEqual([8, 8, 8, 8, 8]);
    // A minimum above it leaves it out; the largest come first.
    expect(rowsOf(await ask('sources', { min: '41' })).find((r) => r.source === `${net}.0/24`)).toBeUndefined();
    const counts = rowsOf(await ask('sources')).map((r) => r.refused as number);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  });

  it('addresses inside one IPv6 /64 are one address; another /64 is another', async () => {
    const target = hash();
    const prefix = `2001:db8:${randomInt(65536).toString(16)}:${randomInt(65536).toString(16)}`;
    await seed([
      ...[1, 2, 3, 4].map((i) => ({ ip: `${prefix}::${i}`, ipNet: `${prefix}::/64`, identifierHash: target })),
      { ip: '2001:db8:ffff:1::1', ipNet: '2001:db8:ffff:1::/64', identifierHash: target },
    ]);
    const mailbox = rowsOf(await ask('mailboxes')).find((r) => r.identifierHash === target);
    expect(mailbox).toMatchObject({ addresses: 2, networks: 2, attempts: 5, refused: 5 });
  });

  it('a new account that signs in from several addresses; an older one only when asked for', async () => {
    const person = await signedInPerson(new Visitor());
    await login(new Visitor(), person);
    await login(new Visitor(), person);
    const fresh = await eventually(
      () => ask('new-accounts', { min: '2' }),
      (rows) => rows.find((r) => r.subjectUserId === person.userId && (r.signIns as number) >= 3),
    );
    expect(fresh.addresses).toBeGreaterThanOrEqual(2);
    expect(fresh.signIns).toBeGreaterThanOrEqual(3);

    const old = `old-${unique()}`;
    const net = network();
    await seed([
      {
        event: 'account.created',
        outcome: 'success',
        subjectUserId: old,
        ip: `${net}.9`,
        ipNet: `${net}.0/24`,
        ts: new Date(Date.now() - 10 * 86_400_000),
      },
      ...fromNetwork(net, 4, 4, { event: 'signin.succeeded', outcome: 'success', subjectUserId: old }),
    ]);
    expect(rowsOf(await ask('new-accounts')).find((r) => r.subjectUserId === old)).toBeUndefined();
    expect(rowsOf(await ask('new-accounts', { age: '30d' })).find((r) => r.subjectUserId === old)).toMatchObject({
      addresses: 4,
      networks: 1,
      signIns: 4,
    });
  });

  it('the breakdown by event, door and reason, and the sign-ups of the window', async () => {
    const door = 'magic-link';
    const net = network();
    await seed(fromNetwork(net, 6, 3, { event: 'signin.challenge_refused', door, reason: 'mail_budget' }));
    const before = await ask('breakdown');
    const row = rowsOf(before).find(
      (r) => r.event === 'signin.challenge_refused' && r.door === door && r.reason === 'mail_budget',
    );
    expect(row!.refused).toBeGreaterThanOrEqual(6);
    expect(row!.addresses).toBeGreaterThanOrEqual(3);
    // Nothing that was let through is in the breakdown, and no alert.
    const events = new Set(rowsOf(before).map((r) => r.event));
    for (const name of ['signin.succeeded', 'account.created', 'token.issued', 'security.alert']) {
      expect(events.has(name)).toBe(false);
    }

    type Signups = { addresses: number; created: number };
    const signupsOf = (reply: Reply): Signups => (reply.body as { signups: Signups }).signups;
    const earlier = signupsOf(before);
    await signedInPerson(new Visitor());
    let now = earlier;
    for (let attempt = 0; attempt < 50 && now.created <= earlier.created; attempt++) {
      await new Promise((r) => setTimeout(r, 100));
      now = signupsOf(await ask('breakdown'));
    }
    expect(now.created).toBeGreaterThan(earlier.created);
    expect(now.addresses).toBeGreaterThan(earlier.addresses);
  });
});

/**
 * The evaluator as the application builds it, over the suite's Postgres and
 * Redis: the same queries, the same lock and quiet marks. The application
 * under test runs its own every minute with the default thresholds, so what
 * is asserted is the table: one alert per subject, whoever wrote it.
 */
describe('the alert evaluator, on real rows', () => {
  let redis: RedisService;
  let raw: Redis;
  let restore: () => void;

  const evaluator = (env: Record<string, string>): SecurityAlertsEvaluator => {
    const settings = fakeSettings({
      ALERT_SIGNUP_BURST_ADDRESSES: '0',
      ALERT_SAME_MAILBOX_ADDRESSES: '0',
      ALERT_NEW_ACCOUNT_MANY_ADDRESSES: '0',
      ALERT_EXISTING_ACCOUNT_REFUSALS: '0',
      ALERT_ACCOUNT_RATE_LIMIT_REFUSALS: '0',
      ALERT_ACCOUNT_ADMIN_REFUSALS: '0',
      ...env,
    });
    const events = new SecurityEventsService(new SecurityEventsStore(db() as never));
    // The suspension as the application wires it: the operator's disable, on the real tables.
    const suspension = new AccountAutoSuspension(
      db() as never,
      settings,
      redis,
      new AccountStateService(db() as never, redis),
      events,
    );
    return new SecurityAlertsEvaluator(
      new SecurityBurstsStore(db() as never),
      settings,
      redis,
      events,
      undefined,
      suspension,
    );
  };

  /** The alerts in the table about one subject, waited for: the row is written without being awaited. */
  async function alertsAbout(where: Record<string, unknown>, atLeast = 1) {
    for (let attempt = 0; attempt < 30; attempt++) {
      const found = await db().securityEvent.findMany({ where: { event: 'security.alert', ...where } });
      if (found.length >= atLeast) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    return [];
  }

  beforeAll(async () => {
    const env: Record<string, unknown> = {
      REDIS_HOST: E2E_REDIS_HOST,
      REDIS_PORT: Number(E2E_REDIS_PORT),
      REDIS_PASSWORD: E2E_REDIS_PASSWORD,
    };
    redis = new RedisService({ get: (key: string, fallback?: unknown) => env[key] ?? fallback } as never);
    await redis.onModuleInit();
    raw = new Redis({
      host: E2E_REDIS_HOST,
      port: Number(E2E_REDIS_PORT),
      password: E2E_REDIS_PASSWORD || undefined,
    });
    // This file's emitter writes rows; its lines would only bury the report.
    const previous = connectSecurityEventSinks({ write: () => undefined });
    restore = () => void connectSecurityEventSinks({ write: previous.write });
  });

  afterAll(async () => {
    restore();
    raw.disconnect();
    await redis.onModuleDestroy();
  });

  it('an account past the refusal threshold is alerted on once, however many passes follow', async () => {
    const account = `acct-${unique()}`;
    await seed(fromNetwork(network(), 25, 6, { subjectUserId: account }));
    const job = evaluator({ ALERT_EXISTING_ACCOUNT_REFUSALS: '20' });
    await job.evaluate();
    const [alert] = await alertsAbout({ subjectUserId: account });
    expect(alert).toMatchObject({ outcome: 'failure', actorKind: 'system', ip: null, ipNet: null });
    expect(alert!.details).toMatchObject({
      rule: 'existing_account_refusals',
      count: 25,
      threshold: 20,
      windowSeconds: 3600,
      addresses: 6,
      doors: ['password'],
    });

    // More of the same wave, and more passes: no second alert.
    await seed(fromNetwork(network(), 30, 3, { subjectUserId: account }));
    const again = [await job.evaluate(), await job.evaluate()].flat();
    expect(again.filter((a) => a.subject === account)).toEqual([]);
    await new Promise((r) => setTimeout(r, 300));
    expect(await alertsAbout({ subjectUserId: account })).toHaveLength(1);

    // The quiet mark is in Redis, for every replica, and ends by itself.
    const ttl = await raw.ttl(`security-alerts:raised:existing_account_refusals:${account}`);
    expect(ttl).toBeGreaterThan(3000);
    expect(ttl).toBeLessThanOrEqual(3600);
  });

  it('an account under the threshold is not alerted on', async () => {
    const account = `acct-${unique()}`;
    await seed(fromNetwork(network(), 19, 6, { subjectUserId: account }));
    const raised = await evaluator({ ALERT_EXISTING_ACCOUNT_REFUSALS: '20' }).evaluate();
    expect(raised.find((a) => a.subject === account)).toBeUndefined();
    await new Promise((r) => setTimeout(r, 300));
    expect(await alertsAbout({ subjectUserId: account }, 1)).toEqual([]);
  });

  it('a mailbox tried from many addresses is alerted on by its hash and domain', async () => {
    const target = hash();
    const net = network();
    await seed(fromNetwork(net, 12, 6, { identifierHash: target }));
    const job = evaluator({ ALERT_SAME_MAILBOX_ADDRESSES: '6' });
    await job.evaluate();
    await job.evaluate();
    const found = await alertsAbout({ details: { path: ['identifierHash'], equals: target } });
    expect(found).toHaveLength(1);
    expect(found[0]!.details).toMatchObject({
      rule: 'same_mailbox_many_addresses',
      count: 6,
      emailDomain: 'seeded.e2e.test',
      attempts: 12,
    });
    expect(JSON.stringify(found[0], (_k, v: unknown) => (typeof v === 'bigint' ? `${v}` : v))).not.toContain(net);
  });

  it('a new account that signed in from many addresses is alerted on once', async () => {
    const account = `new-${unique()}`;
    const net = network();
    await seed([
      { event: 'account.created', outcome: 'success', subjectUserId: account, ip: `${net}.1`, ipNet: `${net}.0/24` },
      ...fromNetwork(net, 7, 7, { event: 'signin.succeeded', outcome: 'success', subjectUserId: account }),
    ]);
    const job = evaluator({ ALERT_NEW_ACCOUNT_MANY_ADDRESSES: '5' });
    await job.evaluate();
    await job.evaluate();
    const found = await alertsAbout({ subjectUserId: account });
    expect(found).toHaveLength(1);
    expect(found[0]!.details).toMatchObject({ rule: 'new_account_many_addresses', count: 7, signIns: 7 });
  });

  it('sign-ups from many addresses: the platform is alerted on once', async () => {
    await seed(
      Array.from({ length: 12 }, (_, i) => {
        const net = network();
        return { event: 'signup.refused', door: 'password', reason: 'disposable_domain', ip: `${net}.${i + 1}`, ipNet: `${net}.0/24` };
      }),
    );
    const job = evaluator({ ALERT_SIGNUP_BURST_ADDRESSES: '10' });
    await job.evaluate();
    await job.evaluate();
    const since = new Date(Date.now() - 3_600_000);
    const found = await alertsAbout({ ts: { gte: since }, details: { path: ['rule'], equals: 'signup_burst' } });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ subjectUserId: null, ip: null });
    expect((found[0]!.details as { count: number }).count).toBeGreaterThanOrEqual(10);
  });

  it('every threshold at 0: nothing is raised, whatever the table holds', async () => {
    const account = `acct-${unique()}`;
    await seed(fromNetwork(network(), 15, 2, { subjectUserId: account }));
    expect(await evaluator({}).evaluate()).toEqual([]);
    expect(await alertsAbout({ subjectUserId: account }, 1)).toEqual([]);
  });

  it('an alert is read with the other events, and is not counted as a refusal of the account', async () => {
    const account = `acct-${unique()}`;
    await seed(fromNetwork(network(), 21, 2, { subjectUserId: account }));
    await evaluator({ ALERT_EXISTING_ACCOUNT_REFUSALS: '20' }).evaluate();
    await alertsAbout({ subjectUserId: account });
    const operator = await personWith({ roles: ['superadmin'] });
    const listed = await new Visitor().get('/v1/admin/security-events', {
      bearer: operator,
      query: { event: 'security.alert', userId: account },
    });
    expect(listed.status).toBe(200);
    expect(rowsOf(listed)).toHaveLength(1);
    const counted = await new Visitor().get(`${BURSTS}/accounts`, {
      bearer: operator,
      query: { window: '10m', limit: '100', min: '21' },
    });
    expect(rowsOf(counted).find((r) => r.subjectUserId === account)).toMatchObject({ refused: 21 });
  });

  describe('an account the alert is about is suspended when nobody has proven a contact for it', () => {
    /** Sign-ins of one account from `count` addresses, as the interceptor writes them. */
    const signIns = (userId: string, count: number): Seed[] =>
      fromNetwork(network(), count, count, {
        event: 'signin.succeeded',
        outcome: 'success',
        subjectUserId: userId,
      });
    /** A limit that refused the account's own requests `count` times. */
    async function limitHits(userId: string, count: number, bucket = 'email-change:daily'): Promise<void> {
      const net = network();
      await db().securityEvent.createMany({
        data: Array.from({ length: count }, (_, i) => ({
          event: 'rate_limit.hit',
          outcome: 'refused',
          reason: 'rate_limited',
          actorKind: 'person',
          actorUserId: userId,
          subjectUserId: userId,
          ip: `${net}.${1 + (i % 200)}`,
          ipNet: `${net}.0/24`,
          details: { bucket },
        })),
      });
    }
    async function suspensionsOf(userId: string, atLeast = 1) {
      for (let attempt = 0; attempt < 30; attempt++) {
        const found = await db().securityEvent.findMany({
          where: { event: 'account.suspended', subjectUserId: userId },
        });
        if (found.length >= atLeast) return found;
        await new Promise((r) => setTimeout(r, 100));
      }
      return [];
    }
    const stateOf = (userId: string) =>
      db().user.findUniqueOrThrow({
        where: { id: userId },
        select: { disabledAt: true, disabledReason: true },
      });
    /** A person holding a token pair whose address is then marked as never verified. */
    async function unprovenWithTokens() {
      const pair = await tokensForNewPerson();
      await db().user.update({ where: { id: pair.person.userId }, data: { emailVerified: false } });
      return pair;
    }
    // The hourly ceiling is one counter in Redis for the whole file.
    beforeEach(async () => {
      await raw.del('security-alerts:suspended:hour', 'security-alerts:raised:auto_suspend_cap:all');
    });

    it('a new unverified account over the threshold is disabled, its tokens are revoked, and an operator gives it back', async () => {
      const pair = await unprovenWithTokens();
      const userId = pair.person.userId;
      await seed(signIns(userId, 7));
      const job = evaluator({ ALERT_NEW_ACCOUNT_MANY_ADDRESSES: '5' });
      const raised = await job.evaluate();
      expect(raised.find((a) => a.subject === userId)).toMatchObject({ suspension: 'suspended' });

      expect(await stateOf(userId)).toMatchObject({
        disabledAt: expect.any(Date),
        disabledReason: 'auto:new_account_many_addresses',
      });
      expect(await db().refreshToken.count({ where: { userId, revoked: false } })).toBe(0);
      expect((await refresh(pair.visitor, pair.clientId, pair.refresh_token)).status).toBe(400);
      const signIn = await new Visitor().post('/v1/auth/password/login', {
        json: { email: pair.person.email, password: pair.person.password },
      });
      expect(signIn.status).toBe(401);

      const [suspended] = await suspensionsOf(userId);
      expect(suspended).toMatchObject({ outcome: 'success', actorKind: 'system', ip: null });
      expect(suspended!.details).toMatchObject({
        rule: 'new_account_many_addresses',
        threshold: 5,
        windowSeconds: 86_400,
      });
      // The seeded addresses, and the one the person really signed in from.
      expect((suspended!.details as { count: number }).count).toBeGreaterThanOrEqual(7);
      const [alert] = await alertsAbout({ subjectUserId: userId });
      expect(alert!.details).toMatchObject({ suspension: 'suspended' });

      // More passes: nothing more happens to it.
      await job.evaluate();
      await job.evaluate();
      expect(await suspensionsOf(userId)).toHaveLength(1);

      // The operator sees it with the other events and enables the account; the same counts do not suspend it again.
      const operator = await personWith({ roles: ['superadmin'] });
      const listed = await new Visitor().get('/v1/admin/security-events', {
        bearer: operator,
        query: { event: 'account.suspended', userId },
      });
      expect(listed.status).toBe(200);
      expect(rowsOf(listed)).toHaveLength(1);
      const enabled = await new Visitor().post(`/v1/admin/users/${userId}/enable`, {
        bearer: operator,
        json: { reason: 'checked' },
      });
      expect(enabled.status).toBeLessThan(300);
      await job.evaluate();
      expect(await stateOf(userId)).toEqual({ disabledAt: null, disabledReason: null });
    });

    it('a verified account over the threshold is alerted on and keeps everything', async () => {
      const pair = await tokensForNewPerson();
      const userId = pair.person.userId;
      await seed(signIns(userId, 9));
      const raised = await evaluator({ ALERT_NEW_ACCOUNT_MANY_ADDRESSES: '5' }).evaluate();
      expect(raised.find((a) => a.subject === userId)).toMatchObject({ suspension: 'proven_contact' });
      expect(await stateOf(userId)).toEqual({ disabledAt: null, disabledReason: null });
      expect((await refresh(pair.visitor, pair.clientId, pair.refresh_token)).status).toBe(200);
      expect(await alertsAbout({ subjectUserId: userId })).toHaveLength(1);
      expect(await suspensionsOf(userId, 1)).toEqual([]);
    });

    it('an operator with an unverified address is alerted on, never suspended', async () => {
      const person = await register(new Visitor());
      await db().user.update({ where: { id: person.userId }, data: { metadata: { roles: ['admin'] } } });
      await seed(signIns(person.userId, 9));
      const raised = await evaluator({ ALERT_NEW_ACCOUNT_MANY_ADDRESSES: '5' }).evaluate();
      expect(raised.find((a) => a.subject === person.userId)).toMatchObject({ suspension: 'privileged' });
      expect(await stateOf(person.userId)).toEqual({ disabledAt: null, disabledReason: null });
    });

    it('with the switch off an unverified account is alerted on and left alone', async () => {
      const person = await register(new Visitor());
      await seed(signIns(person.userId, 9));
      const raised = await evaluator({
        ALERT_NEW_ACCOUNT_MANY_ADDRESSES: '5',
        ALERT_AUTO_SUSPEND_ENABLED: 'false',
      }).evaluate();
      expect(raised.find((a) => a.subject === person.userId)).toMatchObject({ suspension: 'switched_off' });
      expect(await stateOf(person.userId)).toEqual({ disabledAt: null, disabledReason: null });
      expect(await login(new Visitor(), person)).toEqual(expect.any(String));
    });

    it('limits hit on the e-mail address: a count of the account itself, alerted on and suspended', async () => {
      const unverified = await register(new Visitor());
      const verified = await signedInPerson(new Visitor());
      const under = await register(new Visitor());
      await limitHits(unverified.userId, 12);
      await limitHits(verified.userId, 12, 'POST /v1/auth/identity/email/change');
      await limitHits(under.userId, 9);
      // A limit of another route is not counted, however often it refused.
      const elsewhere = await register(new Visitor());
      await limitHits(elsewhere.userId, 40, 'POST /v1/auth/password/login');

      const raised = await evaluator({ ALERT_ACCOUNT_RATE_LIMIT_REFUSALS: '10' }).evaluate();
      const about = (userId: string) => raised.find((a) => a.subject === userId);
      expect(about(unverified.userId)).toMatchObject({
        rule: 'account_rate_limit_refusals',
        count: 12,
        suspension: 'suspended',
      });
      expect(about(verified.userId)).toMatchObject({ count: 12, suspension: 'proven_contact' });
      expect(about(under.userId)).toBeUndefined();
      expect(about(elsewhere.userId)).toBeUndefined();

      expect(await stateOf(unverified.userId)).toMatchObject({
        disabledAt: expect.any(Date),
        disabledReason: 'auto:account_rate_limit_refusals',
      });
      expect(await stateOf(verified.userId)).toEqual({ disabledAt: null, disabledReason: null });
      const [suspended] = await suspensionsOf(unverified.userId);
      expect(suspended!.details).toMatchObject({
        rule: 'account_rate_limit_refusals',
        count: 12,
        threshold: 10,
        buckets: ['email-change:daily'],
      });
    });

    describe('refusals on the admin routes, whatever the account has proven', () => {
      const READS = ['users', 'oauth-clients', 'settings', 'federation', 'security-events', 'signup/disposable-list'];
      /** Ask for admin routes with the person's own first-party token: each is a 403. */
      async function askAdmin(token: string, calls: Array<[method: 'get' | 'put' | 'post', path: string]>) {
        for (const [method, path] of calls) {
          const res = await new Visitor().request(method.toUpperCase(), `/v1/admin/${path}`, {
            bearer: token,
            ...(method === 'get' ? {} : { json: { roles: ['superadmin'] } }),
          });
          expect(res.status).toBe(403);
        }
      }
      const reads = (count: number) => READS.slice(0, count).map((path) => ['get', path] as ['get', string]);
      /** Passes until the account is in what was raised: the rows are written after the answers. */
      async function passUntilAbout(job: SecurityAlertsEvaluator, userId: string) {
        for (let attempt = 0; attempt < 30; attempt++) {
          const found = (await job.evaluate()).find((a) => a.subject === userId);
          if (found) return found;
          await new Promise((r) => setTimeout(r, 100));
        }
        return undefined;
      }
      const job = (env: Record<string, string> = {}) => evaluator({ ALERT_ACCOUNT_ADMIN_REFUSALS: '5', ...env });
      const untouched = { disabledAt: null, disabledReason: null };

      it('a verified ordinary account past the threshold is suspended, and an operator gives it back for good', async () => {
        const pair = await tokensForNewPerson();
        const userId = pair.person.userId;
        const token = await login(new Visitor(), pair.person);
        await askAdmin(token, reads(4));
        await new Promise((r) => setTimeout(r, 400));
        expect((await job().evaluate()).find((a) => a.subject === userId)).toBeUndefined();
        expect(await stateOf(userId)).toEqual(untouched);

        await askAdmin(token, reads(6).slice(4));
        expect(await passUntilAbout(job(), userId)).toMatchObject({
          rule: 'account_admin_route_refusals',
          count: 6,
          threshold: 5,
          suspension: 'suspended',
        });
        expect(await stateOf(userId)).toMatchObject({
          disabledAt: expect.any(Date),
          disabledReason: 'auto:account_admin_route_refusals',
        });
        expect((await refresh(pair.visitor, pair.clientId, pair.refresh_token)).status).toBe(400);
        const [suspended] = await suspensionsOf(userId);
        expect(suspended!.details).toMatchObject({
          rule: 'account_admin_route_refusals',
          count: 6,
          windowSeconds: 900,
          privilegedWrites: 0,
          routes: expect.arrayContaining(['GET /v1/admin/users']),
        });

        const operator = await personWith({ roles: ['superadmin'] });
        const enabled = await new Visitor().post(`/v1/admin/users/${userId}/enable`, {
          bearer: operator,
          json: { reason: 'checked' },
        });
        expect(enabled.status).toBeLessThan(300);
        await job().evaluate();
        await job().evaluate();
        expect(await stateOf(userId)).toEqual(untouched);
        expect(await suspensionsOf(userId)).toHaveLength(1);
      });

      it('one refused attempt to change a privilege is enough', async () => {
        const person = await signedInPerson(new Visitor());
        await askAdmin(person.accessToken, [['put', `users/${person.userId}/roles`]]);
        expect(await passUntilAbout(job(), person.userId)).toMatchObject({ count: 1, suspension: 'suspended' });
        expect(await stateOf(person.userId)).toMatchObject({ disabledReason: 'auto:account_admin_route_refusals' });
        const [suspended] = await suspensionsOf(person.userId);
        expect(suspended!.details).toMatchObject({
          privilegedWrites: 1,
          routes: ['PUT /v1/admin/users/:userId/roles'],
        });
      });

      it('opening the admin page as an ordinary person, however often, is not counted', async () => {
        const person = await signedInPerson(new Visitor());
        await askAdmin(person.accessToken, Array.from({ length: 8 }, () => ['get', 'stats'] as ['get', string]));
        await new Promise((r) => setTimeout(r, 500));
        expect((await job().evaluate()).find((a) => a.subject === person.userId)).toBeUndefined();
        expect(await stateOf(person.userId)).toEqual(untouched);
      });

      it('a tenant admin refused on platform routes, and a demo persona, are neither suspended nor alerted on', async () => {
        const admin = await signedInPerson(new Visitor());
        await db().user.update({
          where: { id: admin.userId },
          data: { metadata: { isAdmin: true, companyId: `tenant-${unique()}` } },
        });
        const adminToken = await login(new Visitor(), admin);
        // Platform-only reads and a platform-only write, from a tenant admin's console.
        await askAdmin(adminToken, [
          ...reads(6),
          ['put', `users/${admin.userId}/roles`],
        ]);
        const demo = await signedInPerson(new Visitor());
        await askAdmin(demo.accessToken, [...reads(6), ['put', `users/${demo.userId}/roles`]]);
        await db().user.update({ where: { id: demo.userId }, data: { metadata: { isDemo: true } } });

        await new Promise((r) => setTimeout(r, 600));
        const raised = [await job().evaluate(), await job().evaluate()].flat();
        for (const userId of [admin.userId, demo.userId]) {
          expect(raised.find((a) => a.subject === userId)).toBeUndefined();
          expect(await stateOf(userId)).toEqual(untouched);
          expect(await alertsAbout({ subjectUserId: userId }, 1)).toEqual([]);
        }
      });

      it('a superadmin is refused nowhere, so there is nothing to count', async () => {
        const operator = await personWith({ roles: ['superadmin'] });
        for (const path of READS) {
          expect((await new Visitor().get(`/v1/admin/${path}`, { bearer: operator })).status).not.toBe(403);
        }
      });

      it('the hourly ceiling holds for this rule too', async () => {
        const people = [];
        for (let i = 0; i < 3; i++) {
          const person = await signedInPerson(new Visitor());
          await askAdmin(person.accessToken, [['put', `users/${person.userId}/roles`]]);
          people.push(person);
        }
        const capped = job({ ALERT_AUTO_SUSPEND_MAX_PER_HOUR: '2' });
        for (const person of people) await passUntilAbout(capped, person.userId);
        await capped.evaluate();
        const ids = people.map((p) => p.userId);
        expect(await db().user.count({ where: { id: { in: ids }, disabledAt: { not: null } } })).toBe(2);
      });
    });

    it('past the hourly ceiling accounts are alerted on and not suspended, and one alert says so', async () => {
      const people = [];
      for (let i = 0; i < 4; i++) people.push(await register(new Visitor()));
      for (const person of people) await limitHits(person.userId, 11 + people.indexOf(person));
      const since = new Date();
      const job = evaluator({ ALERT_ACCOUNT_RATE_LIMIT_REFUSALS: '10', ALERT_AUTO_SUSPEND_MAX_PER_HOUR: '2' });
      await job.evaluate();
      await job.evaluate();

      const ids = people.map((p) => p.userId);
      const disabled = await db().user.count({ where: { id: { in: ids }, disabledAt: { not: null } } });
      expect(disabled).toBe(2);
      for (const id of ids) expect(await alertsAbout({ subjectUserId: id })).toHaveLength(1);
      const said = await alertsAbout({ ts: { gte: since }, details: { path: ['rule'], equals: 'auto_suspend_cap' } });
      expect(said).toHaveLength(1);
    });
  });
});
