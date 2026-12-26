import { apiKeyTable } from '../../organizations/membership-end.test-fixture';
import { Logger } from '@nestjs/common';
import { AccountStateService } from '../../account/account-state.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { settingDef } from '../../common/settings/settings.registry';
import { fakeThrottleRedis } from '../../common/throttle/throttle.test-fixture';
import { AccountAutoSuspension } from '../account-auto-suspension';
import snapshot from '../../access/access-policy.snapshot.json';
import { ADMIN_PRIVILEGED_WRITES, ADMIN_PROBE_ROUTES, ALERT_RULES } from '../alert-rules';
import type { SecurityEventRecord } from '../catalogue';
import { emitSecurityEvent } from '../emit';
import { SecurityAlertsEvaluator } from '../security-alerts.evaluator';
import {
  captureSecurityEvents,
  withChangeTransaction,
  type CapturedSecurityEvents,
} from '../security-events.test-fixture';

const now = new Date('2026-12-24T12:00:00Z');
const DAY = 86_400_000;
const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Row {
  id: string;
  did: string;
  emailVerified: boolean;
  createdAt: Date;
  metadata: unknown;
  disabledAt: Date | null;
  disabledReason: string | null;
  passwordHash: string | null;
  lockoutUntil: Date | null;
  failedLoginCount: number;
  memberships: number;
  vouched: boolean;
}

/** An account as a password sign-up leaves it: an address nobody verified, a day old. */
const account = (n: number, more: Partial<Row> = {}): Row => ({
  id: uid(n),
  did: `did:key:u${n}`,
  emailVerified: false,
  createdAt: new Date(now.getTime() - DAY),
  metadata: null,
  disabledAt: null,
  disabledReason: null,
  passwordHash: '$2a$10$x',
  lockoutUntil: null,
  failedLoginCount: 0,
  memberships: 0,
  vouched: false,
  ...more,
});

/** The rows written with a change, in its transaction (must-write.ts). */
const written: SecurityEventRecord[] = [];

/** The tables the suspension and AccountStateService.disable read and write, in memory. */
function fakeDb(rows: Row[]) {
  const users = new Map(rows.map((row) => [row.id, row]));
  const refreshTokens = rows.flatMap((row) => [
    { userId: row.id, revoked: false },
    { userId: row.id, revoked: false },
  ]);
  const agents = rows.map((row) => ({ userId: row.id, revokedAt: null as Date | null }));
  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        const row = users.get(where.id);
        if (!row) return null;
        return {
          ...row,
          _count: { memberships: row.memberships },
          oauthIdentities: row.vouched ? [{ id: 'identity-1' }] : [],
        };
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = users.get(where.id)!;
        Object.assign(row, { disabledAt: data.disabledAt, disabledReason: data.disabledReason });
        return row;
      }),
    },
    refreshToken: {
      updateMany: jest.fn(
        async ({ where, data }: { where: { userId?: string; revoked?: boolean }; data: { revoked?: boolean } }) => {
          if (where.revoked !== false || !data.revoked) return { count: 0 };
          const live = refreshTokens.filter((t) => t.userId === where.userId && !t.revoked);
          live.forEach((t) => (t.revoked = true));
          return { count: live.length };
        },
      ),
    },
    magicLink: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    apiKey: apiKeyTable(),
    agent: {
      updateMany: jest.fn(async ({ where }: { where: { userId: string } }) => {
        const live = agents.filter((a) => a.userId === where.userId && !a.revokedAt);
        live.forEach((a) => (a.revokedAt = now));
        return { count: live.length };
      }),
    },
  };
  const withEvents = withChangeTransaction(prisma);
  withEvents.securityEvent.create.mockImplementation(async ({ data }: { data: SecurityEventRecord }) => {
    written.push(data);
    return {};
  });
  return { prisma: withEvents, users, refreshTokens, agents };
}

describe('automatic suspension of an account an alert is about', () => {
  let captured: CapturedSecurityEvents;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    captured = captureSecurityEvents();
    written.length = 0;
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    captured.restore();
    jest.restoreAllMocks();
  });

  const setup = (rows: Row[], env: Record<string, string> = {}, redis = fakeThrottleRedis()) => {
    const db = fakeDb(rows);
    const audit = { record: jest.fn(async () => undefined), recordRow: jest.fn(async () => undefined) };
    const state = new AccountStateService(db.prisma as never, redis.redis as never, audit as never);
    const disable = jest.spyOn(state, 'disable');
    const settings = fakeSettings(env);
    const events = { emit: emitSecurityEvent };
    const suspension = new AccountAutoSuspension(
      db.prisma as never,
      settings,
      redis.redis as never,
      state,
      events as never,
    );
    const bursts = {
      signups: jest.fn().mockResolvedValue({ addresses: 0, networks: 0, attempts: 0, created: 0 }),
      mailboxes: jest.fn().mockResolvedValue([]),
      newAccounts: jest.fn().mockResolvedValue([]),
      accounts: jest.fn().mockResolvedValue([]),
      limitHits: jest.fn().mockResolvedValue([]),
      adminRefusals: jest.fn().mockResolvedValue([]),
    };
    const evaluator = new SecurityAlertsEvaluator(
      bursts as never,
      settings,
      redis.redis as never,
      events as never,
      undefined,
      suspension,
    );
    return { ...db, redis, audit, disable, suspension, bursts, evaluator };
  };

  const cause = (userId: string, rule = 'new_account_many_addresses') => ({
    rule,
    userId,
    count: 9,
    threshold: 5,
    windowSeconds: 86_400,
    details: { signIns: 14, networks: 8 },
  });
  const manyAddresses = (ids: string[]) =>
    ids.map((subjectUserId) => ({ subjectUserId, createdAt: now, addresses: 9, networks: 8, signIns: 14, lastAt: now }));
  const of = (event: string) => [...captured.records, ...written].filter((r) => r.event === event);

  it('the switch, the age and the ceiling are runtime settings beside the thresholds', () => {
    const keys = [
      ['ALERT_AUTO_SUSPEND_ENABLED', 'flag', 'true'],
      ['ALERT_AUTO_SUSPEND_MAX_ACCOUNT_AGE_DAYS', 'text', '7'],
      ['ALERT_AUTO_SUSPEND_MAX_PER_HOUR', 'text', '20'],
      ['ALERT_ACCOUNT_RATE_LIMIT_REFUSALS', 'text', '10'],
      ['ALERT_ACCOUNT_RATE_LIMIT_WINDOW_MINUTES', 'text', '60'],
    ];
    for (const [key, type, value] of keys) {
      expect(settingDef(key!)).toMatchObject({ type, default: value, group: 'Security alerts' });
    }
  });

  it('only rules that count what the account did itself may suspend', () => {
    expect(ALERT_RULES.filter((r) => r.suspends).map((r) => r.rule)).toEqual([
      'new_account_many_addresses',
      'account_rate_limit_refusals',
      'account_admin_route_refusals',
    ]);
    // And only the one about admin routes reaches an account with a proven contact.
    expect(ALERT_RULES.filter((r) => r.anyAccount).map((r) => r.rule)).toEqual([
      'account_admin_route_refusals',
    ]);
  });

  it('a new account with no proven contact is disabled, and what it was signed in with is ended', async () => {
    const { suspension, users, refreshTokens, agents, audit } = setup([account(1)]);
    expect(await suspension.consider(cause(uid(1)), now)).toBe('suspended');

    expect(users.get(uid(1))).toMatchObject({ disabledReason: 'auto:new_account_many_addresses' });
    expect(users.get(uid(1))!.disabledAt).toBeInstanceOf(Date);
    expect(refreshTokens.every((t) => t.revoked)).toBe(true);
    expect(agents.every((a) => a.revokedAt)).toBe(true);
    // The operator's path, with the server named as who did it.
    expect(audit.recordRow).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'admin.user.disabled',
        metadata: expect.objectContaining({ actor: 'system:security-alerts', refreshTokensRevoked: 2 }),
      }),
    );
    expect(of('account.suspended')).toHaveLength(1);
    expect(of('account.suspended')[0]).toMatchObject({
      outcome: 'success',
      actorKind: 'system',
      subjectUserId: uid(1),
      reason: 'account_disabled',
      ip: null,
      details: {
        rule: 'new_account_many_addresses',
        count: 9,
        threshold: 5,
        windowSeconds: 86_400,
        signIns: 14,
      },
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('account suspended: rule=new_account_many_addresses'));
  });

  it.each([
    ['a verified address', { emailVerified: true }, 'proven_contact'],
    ['a Telegram or SAML sign-in', { vouched: true }, 'proven_contact'],
    ['a membership of an organisation', { memberships: 1 }, 'proven_contact'],
    ['an operator', { metadata: { isSuperadmin: true } }, 'privileged'],
    ['an admin by role', { metadata: { roles: ['admin'] } }, 'privileged'],
    ['a tenant admin', { metadata: { isAdmin: true, companyId: 'tenant-1' } }, 'privileged'],
    ['a demo persona', { metadata: { isDemo: true } }, 'privileged'],
    ['an account older than the age', { createdAt: new Date(now.getTime() - 8 * DAY) }, 'too_old'],
    ['an account already disabled', { disabledAt: new Date(now.getTime() - 1000) }, 'already_disabled'],
  ] as const)('%s is never suspended', async (_what, more, outcome) => {
    const { suspension, disable, users, refreshTokens } = setup([account(1, more as Partial<Row>)]);
    const before = users.get(uid(1))!.disabledAt;
    expect(await suspension.consider(cause(uid(1)), now)).toBe(outcome);
    expect(disable).not.toHaveBeenCalled();
    expect(users.get(uid(1))!.disabledAt).toBe(before);
    expect(refreshTokens.some((t) => t.revoked)).toBe(false);
    expect(of('account.suspended')).toEqual([]);
  });

  it('a subject that is no account of this server is left alone', async () => {
    const { suspension, disable, prisma } = setup([account(1)]);
    expect(await suspension.consider(cause('acct-not-a-uuid'), now)).toBe('no_account');
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(await suspension.consider(cause(uid(99)), now)).toBe('no_account');
    expect(disable).not.toHaveBeenCalled();
  });

  it('the age is the setting: an operator who raises it reaches an older account', async () => {
    const old = { createdAt: new Date(now.getTime() - 20 * DAY) };
    expect(await setup([account(1, old)]).suspension.consider(cause(uid(1)), now)).toBe('too_old');
    const raised = setup([account(1, old)], { ALERT_AUTO_SUSPEND_MAX_ACCOUNT_AGE_DAYS: '30' });
    expect(await raised.suspension.consider(cause(uid(1)), now)).toBe('suspended');
    // A value that is no whole number in range is not obeyed.
    const nonsense = setup([account(1, old)], { ALERT_AUTO_SUSPEND_MAX_ACCOUNT_AGE_DAYS: 'forever' });
    expect(await nonsense.suspension.consider(cause(uid(1)), now)).toBe('too_old');
  });

  it('with the switch off nothing is disabled, whatever the rule', async () => {
    const { suspension, disable } = setup([account(1)], { ALERT_AUTO_SUSPEND_ENABLED: 'false' });
    expect(await suspension.consider(cause(uid(1)), now)).toBe('switched_off');
    expect(await suspension.consider({ ...cause(uid(1)), anyAccount: true }, now)).toBe('switched_off');
    expect(disable).not.toHaveBeenCalled();
  });

  it('at most the ceiling in an hour: the rest are left, one alert says so, and the next hour goes on', async () => {
    const rows = [1, 2, 3, 4, 5].map((n) => account(n));
    const { suspension, users, redis } = setup(rows, { ALERT_AUTO_SUSPEND_MAX_PER_HOUR: '2' });
    const outcomes = [];
    for (const row of rows) outcomes.push(await suspension.consider(cause(row.id), now));
    expect(outcomes).toEqual(['suspended', 'suspended', 'cap_reached', 'cap_reached', 'cap_reached']);
    expect([...users.values()].filter((u) => u.disabledAt)).toHaveLength(2);
    expect(of('account.suspended')).toHaveLength(2);
    const said = of('security.alert').filter((r) => r.details?.rule === 'auto_suspend_cap');
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ actorKind: 'system', subjectUserId: null, details: { threshold: 2 } });

    redis.advance(3_600_000);
    expect(await suspension.consider(cause(uid(3)), now)).toBe('suspended');
  });

  it('a ceiling of 0 suspends nobody', async () => {
    const { suspension, disable } = setup([account(1)], { ALERT_AUTO_SUSPEND_MAX_PER_HOUR: '0' });
    expect(await suspension.consider(cause(uid(1)), now)).toBe('cap_reached');
    expect(disable).not.toHaveBeenCalled();
  });

  it('an account an operator gave back is not suspended again by the same counts', async () => {
    const { suspension, users, disable, redis } = setup([account(1)]);
    expect(await suspension.consider(cause(uid(1)), now)).toBe('suspended');
    expect(await suspension.consider(cause(uid(1)), now)).toBe('already_disabled');
    Object.assign(users.get(uid(1))!, { disabledAt: null, disabledReason: null });
    expect(await suspension.consider(cause(uid(1)), now)).toBe('recently_suspended');
    expect(disable).toHaveBeenCalledTimes(1);
    // A day on, the counts that did it have left every window.
    redis.advance(86_400_000);
    expect(await suspension.consider(cause(uid(1)), now)).toBe('suspended');
  });

  // The disable and both its events are one transaction (must-write.ts).
  it('a suspension whose record cannot be stored disables nobody, and can be tried again', async () => {
    const { suspension, prisma, users, redis } = setup([account(1)]);
    const store = prisma.securityEvent.create.getMockImplementation()!;
    prisma.securityEvent.create.mockImplementation(async (row: { data: SecurityEventRecord }) => {
      if (row.data.event === 'account.suspended') throw new Error('read-only');
      return store(row);
    });
    // The fake applies writes at once; the real transaction rolls them back (must-write.e2e-spec.ts).
    expect(await suspension.consider(cause(uid(1)), now)).toBe('failed');
    expect(of('account.suspended')).toEqual([]);
    expect(captured.lines.filter((line) => line.includes('account.disabled'))).toEqual([]);
    expect(await redis.redis.exists(`security-alerts:suspended:account:${uid(1)}`)).toBe(false);
    Object.assign(users.get(uid(1))!, { disabledAt: null, disabledReason: null });
    written.length = 0;
    prisma.securityEvent.create.mockImplementation(store);
    expect(await suspension.consider(cause(uid(1)), now)).toBe('suspended');
    expect(of('account.disabled')).toEqual([
      expect.objectContaining({ actorKind: 'system', details: expect.objectContaining({ cause: 'auto_suspend' }) }),
    ]);
  });

  it('a disable that fails is logged, changes nothing and can be tried again', async () => {
    const { suspension, disable } = setup([account(1)]);
    disable.mockRejectedValueOnce(new Error('connection lost'));
    expect(await suspension.consider(cause(uid(1)), now)).toBe('failed');
    expect(of('account.suspended')).toEqual([]);
    expect(await suspension.consider(cause(uid(1)), now)).toBe('suspended');
  });

  describe('from the evaluator', () => {
    it('the alert says what became of the account, and later passes do nothing more', async () => {
      const { evaluator, bursts, disable } = setup([account(1), account(2, { emailVerified: true })]);
      bursts.newAccounts.mockResolvedValue(manyAddresses([uid(1), uid(2)]));
      const raised = await evaluator.evaluate(now);
      expect(raised.map((a) => [a.subject, a.suspension])).toEqual([
        [uid(1), 'suspended'],
        [uid(2), 'proven_contact'],
      ]);
      expect(of('security.alert').map((r) => [r.subjectUserId, r.details?.suspension])).toEqual([
        [uid(1), 'suspended'],
        [uid(2), 'proven_contact'],
      ]);
      expect(of('account.suspended').map((r) => r.subjectUserId)).toEqual([uid(1)]);

      expect(await evaluator.evaluate(now)).toEqual([]);
      expect(await evaluator.evaluate(now)).toEqual([]);
      expect(disable).toHaveBeenCalledTimes(1);
      expect(of('security.alert')).toHaveLength(2);
    });

    it('limits hit on the e-mail address: alerted on, and suspended on the same condition', async () => {
      const { evaluator, bursts, users } = setup([account(1), account(2, { emailVerified: true })]);
      bursts.limitHits.mockResolvedValue(
        [uid(1), uid(2)].map((subjectUserId) => ({
          subjectUserId,
          refused: 12,
          addresses: 7,
          buckets: ['email-change:daily'],
          lastAt: now,
        })),
      );
      const raised = await evaluator.evaluate(now);
      expect(raised.map((a) => [a.rule, a.subject, a.count, a.suspension])).toEqual([
        ['account_rate_limit_refusals', uid(1), 12, 'suspended'],
        ['account_rate_limit_refusals', uid(2), 12, 'proven_contact'],
      ]);
      expect(users.get(uid(1))!.disabledReason).toBe('auto:account_rate_limit_refusals');
      expect(users.get(uid(2))!.disabledAt).toBeNull();
      expect(of('account.suspended')[0]!.details).toMatchObject({
        rule: 'account_rate_limit_refusals',
        count: 12,
        threshold: 10,
        windowSeconds: 3600,
        buckets: ['email-change:daily'],
      });
    });

    it('the window of the limits rule is its setting, in minutes', async () => {
      const { evaluator, bursts } = setup([], {
        ALERT_ACCOUNT_RATE_LIMIT_REFUSALS: '4',
        ALERT_ACCOUNT_RATE_LIMIT_WINDOW_MINUTES: '15',
      });
      await evaluator.evaluate(now);
      expect(bursts.limitHits).toHaveBeenCalledWith(
        expect.objectContaining({ since: new Date(now.getTime() - 900_000), min: 4 }),
      );
      const odd = setup([], { ALERT_ACCOUNT_RATE_LIMIT_WINDOW_MINUTES: '0' });
      await odd.evaluator.evaluate(now);
      expect(odd.bursts.limitHits).toHaveBeenCalledWith(
        expect.objectContaining({ since: new Date(now.getTime() - 3_600_000) }),
      );
    });

    it('with the switch off the alert is all there is; switched on, the account is taken on a later pass', async () => {
      const redis = fakeThrottleRedis();
      const off = setup([account(1)], { ALERT_AUTO_SUSPEND_ENABLED: 'false' }, redis);
      off.bursts.newAccounts.mockResolvedValue(manyAddresses([uid(1)]));
      expect(await off.evaluator.evaluate(now)).toMatchObject([{ subject: uid(1), suspension: 'switched_off' }]);
      expect(off.users.get(uid(1))!.disabledAt).toBeNull();
      expect(of('account.suspended')).toEqual([]);

      const on = setup([account(1)], {}, redis);
      on.bursts.newAccounts.mockResolvedValue(manyAddresses([uid(1)]));
      // The alert was raised already: the wave is still one alert, and the account is suspended.
      expect(await on.evaluator.evaluate(now)).toEqual([]);
      expect(on.users.get(uid(1))!.disabledAt).toBeInstanceOf(Date);
      expect(of('account.suspended')).toHaveLength(1);
      expect(of('security.alert')).toHaveLength(1);
    });

    it('a rule about what others do to an account never suspends it', async () => {
      const { evaluator, bursts, disable, prisma } = setup([account(1)]);
      bursts.accounts.mockResolvedValue([
        { subjectUserId: uid(1), refused: 60, addresses: 30, networks: 30, doors: ['password'], reasons: ['bad_credentials'], lastAt: now },
      ]);
      bursts.mailboxes.mockResolvedValue([
        { identifierHash: 'a'.repeat(32), identifierKind: 'email', emailDomain: 'mail.example', subjectUserId: uid(1), addresses: 30, networks: 30, attempts: 60, refused: 60, lastAt: now },
      ]);
      const raised = await evaluator.evaluate(now);
      expect(raised.map((a) => a.suspension)).toEqual([undefined, undefined]);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(disable).not.toHaveBeenCalled();
    });

    describe('refusals on the admin routes', () => {
      const old = { emailVerified: true, memberships: 1, createdAt: new Date(now.getTime() - 400 * DAY) };
      const refusals = (userId: string, refused: number, privilegedWrites = 0) => ({
        subjectUserId: userId,
        refused,
        privilegedWrites,
        addresses: 1,
        routes: ['GET /v1/admin/users', 'PUT /v1/admin/users/:userId/roles'],
        lastAt: now,
      });

      it('the routes that change a privilege, and the probe, are routes of this server', () => {
        const routes = Object.keys(snapshot);
        for (const route of [...ADMIN_PRIVILEGED_WRITES, ...ADMIN_PROBE_ROUTES]) expect(routes).toContain(route);
        expect(ADMIN_PRIVILEGED_WRITES.every((r) => !r.startsWith('GET ') && r.includes(' /v1/admin/'))).toBe(true);
        expect(ADMIN_PRIVILEGED_WRITES).toEqual(
          expect.arrayContaining([
            'PUT /v1/admin/users/:userId/roles',
            'POST /v1/admin/users/:userId/disable',
            'POST /v1/admin/users/:userId/enable',
            'DELETE /v1/admin/users/:userId',
            'PUT /v1/admin/settings/:key',
            'POST /v1/admin/oauth-clients/:clientId/rotate-secret',
          ]),
        );
      });

      it('the question: 5 in 15 minutes, the probe left out, one privileged write enough', async () => {
        const { evaluator, bursts } = setup([]);
        await evaluator.evaluate(now);
        expect(bursts.adminRefusals).toHaveBeenCalledWith({
          since: new Date(now.getTime() - 900_000),
          min: 5,
          limit: 20,
          like: '% /v1/admin/%',
          probes: ['GET /v1/admin/stats'],
          writes: ADMIN_PRIVILEGED_WRITES,
        });
        const set = setup([], {
          ALERT_ACCOUNT_ADMIN_REFUSALS: '3',
          ALERT_ACCOUNT_ADMIN_REFUSALS_WINDOW_MINUTES: '60',
        });
        await set.evaluator.evaluate(now);
        expect(set.bursts.adminRefusals).toHaveBeenCalledWith(
          expect.objectContaining({ since: new Date(now.getTime() - 3_600_000), min: 3 }),
        );
        const off = setup([], { ALERT_ACCOUNT_ADMIN_REFUSALS: '0' });
        await off.evaluator.evaluate(now);
        expect(off.bursts.adminRefusals).not.toHaveBeenCalled();
      });

      it('a verified, long-standing ordinary account is suspended: over the threshold, or at one privileged write', async () => {
        const { evaluator, bursts, users, refreshTokens } = setup([account(1, old), account(2, old)]);
        bursts.adminRefusals.mockResolvedValue([refusals(uid(1), 10), refusals(uid(2), 1, 1)]);
        const raised = await evaluator.evaluate(now);
        expect(raised.map((a) => [a.rule, a.subject, a.count, a.suspension])).toEqual([
          ['account_admin_route_refusals', uid(1), 10, 'suspended'],
          ['account_admin_route_refusals', uid(2), 1, 'suspended'],
        ]);
        for (const n of [1, 2]) {
          expect(users.get(uid(n))).toMatchObject({ disabledReason: 'auto:account_admin_route_refusals' });
          expect(users.get(uid(n))!.disabledAt).toBeInstanceOf(Date);
        }
        expect(refreshTokens.every((t) => t.revoked)).toBe(true);
        expect(of('account.suspended').map((r) => r.details)).toEqual([
          expect.objectContaining({ rule: 'account_admin_route_refusals', count: 10, threshold: 5, windowSeconds: 900 }),
          expect.objectContaining({ count: 1, privilegedWrites: 1, routes: expect.arrayContaining(['PUT /v1/admin/users/:userId/roles']) }),
        ]);
      });

      it.each([
        ['a superadmin', { isSuperadmin: true }],
        ['a superadmin by role', { roles: ['superadmin'] }],
        ['a tenant admin', { isAdmin: true, companyId: 'tenant-1' }],
        ['an admin by role', { roles: ['admin'], companyId: 'tenant-1' }],
        ['a demo persona', { isDemo: true }],
      ])('%s is neither suspended nor alerted on', async (_who, metadata) => {
        const { evaluator, bursts, disable } = setup([account(1, { ...old, metadata })]);
        bursts.adminRefusals.mockResolvedValue([refusals(uid(1), 40, 6)]);
        expect(await evaluator.evaluate(now)).toEqual([]);
        expect(disable).not.toHaveBeenCalled();
        expect(of('security.alert')).toEqual([]);
        expect(of('account.suspended')).toEqual([]);
      });

      it('the switch, the hourly ceiling and the grace after an operator enabled the account all hold', async () => {
        const off = setup([account(1, old)], { ALERT_AUTO_SUSPEND_ENABLED: 'false' });
        off.bursts.adminRefusals.mockResolvedValue([refusals(uid(1), 9)]);
        expect(await off.evaluator.evaluate(now)).toMatchObject([{ suspension: 'switched_off' }]);
        expect(off.users.get(uid(1))!.disabledAt).toBeNull();

        const rows = [1, 2, 3].map((n) => account(n, old));
        const capped = setup(rows, { ALERT_AUTO_SUSPEND_MAX_PER_HOUR: '2' });
        capped.bursts.adminRefusals.mockResolvedValue(rows.map((r) => refusals(r.id, 9)));
        expect((await capped.evaluator.evaluate(now)).map((a) => a.suspension)).toEqual([
          'suspended',
          'suspended',
          'cap_reached',
        ]);

        const again = setup([account(1, old)]);
        again.bursts.adminRefusals.mockResolvedValue([refusals(uid(1), 9)]);
        await again.evaluator.evaluate(now);
        Object.assign(again.users.get(uid(1))!, { disabledAt: null, disabledReason: null });
        await again.evaluator.evaluate(now);
        await again.evaluator.evaluate(now);
        expect(again.disable).toHaveBeenCalledTimes(1);
        expect(again.users.get(uid(1))!.disabledAt).toBeNull();
      });
    });

    it('the ceiling holds across passes: a rule gone wrong cannot disable everybody', async () => {
      const rows = Array.from({ length: 30 }, (_, i) => account(i + 1));
      const { evaluator, bursts, users } = setup(rows);
      bursts.newAccounts.mockResolvedValue(manyAddresses(rows.slice(0, 20).map((r) => r.id)));
      bursts.limitHits.mockResolvedValue(
        rows.slice(20).map((r) => ({ subjectUserId: r.id, refused: 50, addresses: 1, buckets: ['email-change:daily'], lastAt: now })),
      );
      for (let pass = 0; pass < 5; pass++) await evaluator.evaluate(now);
      expect([...users.values()].filter((u) => u.disabledAt)).toHaveLength(20);
      expect(of('account.suspended')).toHaveLength(20);
      // Everybody was alerted on all the same.
      expect(of('security.alert').filter((r) => r.subjectUserId)).toHaveLength(30);
    });
  });
});
