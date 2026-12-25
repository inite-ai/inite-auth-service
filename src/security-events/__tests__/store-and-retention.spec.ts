import { Prisma } from '@prisma/client';
import { MetricsService } from '../../common/metrics.service';
import { settingDef, validateSettingValue } from '../../common/settings/settings.registry';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { VOLUME_EVENT_NAMES, type SecurityEventRecord } from '../catalogue';
import { emitSecurityEvent, resetSecurityEventSinks } from '../emit';
import { toSecurityEventRecord } from '../security-event-record';
import { SecurityEventsRetention } from '../security-events.retention';
import { SecurityEventsService } from '../security-events.service';
import { SecurityEventsStore } from '../security-events.store';

const DAY = 86_400_000;
const record = (over: Partial<SecurityEventRecord> = {}): SecurityEventRecord => ({
  ...toSecurityEventRecord({ event: 'signin.succeeded', door: 'passkey', subjectUserId: 'u1' }),
  ...over,
});

function fakePrisma() {
  const securityEvent = {
    create: jest.fn().mockResolvedValue({}),
    findMany: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
    deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
  };
  return { securityEvent };
}

describe('the security_events table', () => {
  it('stores the record as it is; empty details are a database null', async () => {
    const prisma = fakePrisma();
    const store = new SecurityEventsStore(prisma as never);
    await store.insert(record({ details: { amr: ['fido'] } }));
    await store.insert(record({ details: null }));
    const [first, second] = prisma.securityEvent.create.mock.calls.map((c) => c[0].data);
    expect(first).toMatchObject({
      event: 'signin.succeeded',
      door: 'passkey',
      subjectUserId: 'u1',
      details: { amr: ['fido'] },
    });
    expect(second.details).toBe(Prisma.DbNull);
  });

  it('lists newest first and returns the 64-bit id as text', async () => {
    const prisma = fakePrisma();
    prisma.securityEvent.findMany.mockResolvedValue([
      { id: 9007199254740993n, event: 'signin.succeeded' },
    ]);
    prisma.securityEvent.count.mockResolvedValue(1);
    const result = await new SecurityEventsStore(prisma as never).list({});
    expect(result.rows).toEqual([{ id: '9007199254740993', event: 'signin.succeeded' }]);
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(prisma.securityEvent.findMany.mock.calls[0][0]).toMatchObject({
      where: {},
      orderBy: [{ ts: 'desc' }, { id: 'desc' }],
      skip: 0,
      take: 50,
    });
    expect(result.pagination).toEqual({ page: 1, limit: 50, total: 1, pages: 1 });
  });

  it('filters by event, door, outcome, client, account and time', async () => {
    const prisma = fakePrisma();
    const since = new Date('2026-12-01T00:00:00Z');
    const until = new Date('2026-12-24T00:00:00Z');
    await new SecurityEventsStore(prisma as never).list({
      event: 'signin.refused',
      door: 'password',
      outcome: 'refused',
      clientId: 'shop',
      userId: 'u1',
      since,
      until,
      page: 3,
      limit: 20,
    });
    const args = prisma.securityEvent.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      AND: [
        { event: 'signin.refused' },
        { door: 'password' },
        { outcome: 'refused' },
        // The client the event names, or the client that acted.
        { OR: [{ clientId: 'shop' }, { actorClientId: 'shop' }] },
        // The account concerned, the one that acted, or the one an agent acted for.
        { OR: [{ subjectUserId: 'u1' }, { actorUserId: 'u1' }, { onBehalfOfUserId: 'u1' }] },
        { ts: { gte: since } },
        { ts: { lte: until } },
      ],
    });
    expect(args).toMatchObject({ skip: 40, take: 20 });
    expect(prisma.securityEvent.count).toHaveBeenCalledWith({ where: args.where });
  });

  it('a page is at most 200 rows and at least one', async () => {
    const prisma = fakePrisma();
    const store = new SecurityEventsStore(prisma as never);
    await store.list({ limit: 100_000, page: -4 });
    await store.list({ limit: 0 });
    expect(prisma.securityEvent.findMany.mock.calls.map((c) => [c[0].skip, c[0].take])).toEqual([
      [0, 200],
      [0, 1],
    ]);
  });

  it('prune removes each class only past its own cutoff, and never without one', async () => {
    const prisma = fakePrisma();
    prisma.securityEvent.deleteMany
      .mockResolvedValueOnce({ count: 7 })
      .mockResolvedValueOnce({ count: 2 });
    const change = new Date('2025-11-19T00:00:00Z');
    const volume = new Date('2026-09-25T00:00:00Z');
    const removed = await new SecurityEventsStore(prisma as never).prune({ change, volume });
    expect(removed).toEqual({ volume: 7, change: 2 });
    expect(prisma.securityEvent.deleteMany.mock.calls.map((c) => c[0])).toEqual([
      { where: { ts: { lt: volume }, event: { in: VOLUME_EVENT_NAMES } } },
      { where: { ts: { lt: change }, event: { notIn: VOLUME_EVENT_NAMES } } },
    ]);
  });
});

describe('retention is a runtime setting', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  const retention = (
    env: Record<string, string>,
    prune = jest.fn().mockResolvedValue({ change: 0, volume: 0 }),
  ) => ({
    prune,
    job: new SecurityEventsRetention({ prune } as never, fakeSettings(env)),
  });

  it('both keys are in the settings registry as durations, with their defaults', () => {
    expect(settingDef('SECURITY_EVENTS_RETENTION')).toMatchObject({
      type: 'duration',
      default: '400d',
    });
    expect(settingDef('SECURITY_EVENTS_VOLUME_RETENTION')).toMatchObject({
      type: 'duration',
      default: '90d',
    });
    expect(validateSettingValue(settingDef('SECURITY_EVENTS_RETENTION')!, '30d')).toBeNull();
    expect(
      validateSettingValue(settingDef('SECURITY_EVENTS_RETENTION')!, 'forever'),
    ).not.toBeNull();
  });

  it('unset: changes are kept 400 days, volume events 90', async () => {
    const { job, prune } = retention({});
    await job.run(now);
    expect(prune).toHaveBeenCalledWith({
      change: new Date(now.getTime() - 400 * DAY),
      volume: new Date(now.getTime() - 90 * DAY),
    });
  });

  it('an operator’s value is obeyed at the next pass, without a restart', async () => {
    const env: Record<string, string> = {
      SECURITY_EVENTS_RETENTION: '30d',
      SECURITY_EVENTS_VOLUME_RETENTION: '7d',
    };
    const { job, prune } = retention(env);
    await job.run(now);
    env.SECURITY_EVENTS_VOLUME_RETENTION = '14d';
    await job.run(now);
    expect(prune.mock.calls.map((c) => c[0].volume)).toEqual([
      new Date(now.getTime() - 7 * DAY),
      new Date(now.getTime() - 14 * DAY),
    ]);
    expect(prune.mock.calls[0][0].change).toEqual(new Date(now.getTime() - 30 * DAY));
  });

  it.each(['0', '5m', '23h', 'never', ''])(
    'a value that would empty the table (%j) is not obeyed: the default applies',
    (value) => {
      const { job } = retention({
        SECURITY_EVENTS_RETENTION: value,
        SECURITY_EVENTS_VOLUME_RETENTION: value,
      });
      expect(job.periods()).toEqual({ change: 400 * 86_400, volume: 90 * 86_400 });
    },
  );

  it('a pass that fails is logged and tried again next time; it never throws', async () => {
    const { job } = retention({}, jest.fn().mockRejectedValue(new Error('db down')));
    await expect(job.run(now)).resolves.toBeNull();
  });

  it('the timers do not keep the process alive and are cleared on shutdown', () => {
    jest.useFakeTimers();
    try {
      const { job, prune } = retention({});
      job.onModuleInit();
      jest.advanceTimersByTime(60_000);
      expect(prune).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(3_600_000);
      expect(prune).toHaveBeenCalledTimes(2);
      job.onModuleDestroy();
      jest.advanceTimersByTime(10 * 3_600_000);
      expect(prune).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the emitter as the application runs it', () => {
  const quiet = () => resetSecurityEventSinks({ write: () => undefined });
  afterEach(() => resetSecurityEventSinks());

  it('stores every event and counts it on /metrics by name and outcome', async () => {
    quiet();
    const insert = jest.fn().mockResolvedValue(undefined);
    const metrics = new MetricsService();
    const service = new SecurityEventsService({ insert } as never, metrics);
    service.emit({ event: 'signin.succeeded', door: 'passkey', subjectUserId: 'u1' });
    service.emit({ event: 'signin.refused', door: 'password', reason: 'http_401' });
    service.emit({
      event: 'signin.refused',
      door: 'password',
      reason: 'someone@example.test tried',
    });
    // Code built without dependency injection reaches the same sinks.
    emitSecurityEvent({ event: 'token.issued', grant: 'authorization_code', clientId: 'shop' });
    expect(insert).toHaveBeenCalledTimes(4);
    const { body } = await metrics.expose();
    expect(body).toContain('security_events_total{event="signin.succeeded",outcome="success"} 1');
    expect(body).toContain('security_events_total{event="signin.refused",outcome="refused"} 2');
    expect(body).toContain('security_events_total{event="token.issued",outcome="success"} 1');
    expect(body).toContain('auth_signin_total{method="passkey",outcome="success",reason="none"} 1');
    expect(body).toContain(
      'auth_signin_total{method="password",outcome="refused",reason="unauthenticated"} 1',
    );
    // A reason that is not a code is one label value, not one per text.
    expect(body).toContain(
      'auth_signin_total{method="password",outcome="refused",reason="other"} 1',
    );
    // No label carries an account, a client or an address.
    expect(body).not.toMatch(/u1|shop|example\.test/);
  });

  it('an event the table refused is counted, and the caller never hears of it', async () => {
    quiet();
    const metrics = new MetricsService();
    const service = new SecurityEventsService(
      { insert: jest.fn().mockRejectedValue(new Error('db down\n  at x')) } as never,
      metrics,
    );
    expect(() => service.emit({ event: 'token.revoked', clientId: 'shop' })).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    expect((await metrics.expose()).body).toContain(
      'security_event_write_failures_total{class="volume",effect="lost"} 1',
    );
  });

  it('on shutdown the sinks are disconnected', () => {
    quiet();
    const insert = jest.fn().mockResolvedValue(undefined);
    const service = new SecurityEventsService({ insert } as never);
    service.onModuleDestroy();
    resetSecurityEventSinks({ write: () => undefined });
    service.emit({ event: 'token.revoked', clientId: 'shop' });
    expect(insert).not.toHaveBeenCalled();
  });
});
