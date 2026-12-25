import { Logger } from '@nestjs/common';
import { settingDef } from '../../common/settings/settings.registry';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { fakeThrottleRedis } from '../../common/throttle/throttle.test-fixture';
import { ALERT_RULES } from '../alert-rules';
import { SecurityAlertsEvaluator } from '../security-alerts.evaluator';
import { captureSecurityEvents, type CapturedSecurityEvents } from '../security-events.test-fixture';
import { emitSecurityEvent } from '../emit';

const HASH = '0123456789abcdef0123456789abcdef';
const ADDRESS = 'someone@mail.example';

/** A table with nothing in it, to which a test adds what a rule should find. */
function fakeBursts() {
  return {
    signups: jest.fn().mockResolvedValue({ addresses: 0, networks: 0, attempts: 0, created: 0 }),
    mailboxes: jest.fn().mockResolvedValue([]),
    newAccounts: jest.fn().mockResolvedValue([]),
    accounts: jest.fn().mockResolvedValue([]),
    limitHits: jest.fn().mockResolvedValue([]),
    adminRefusals: jest.fn().mockResolvedValue([]),
  };
}

describe('the alert evaluator', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  let captured: CapturedSecurityEvents;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    captured = captureSecurityEvents();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => {
    captured.restore();
    jest.restoreAllMocks();
  });

  const setup = (env: Record<string, string> = {}, redis = fakeThrottleRedis()) => {
    const bursts = fakeBursts();
    const inc = jest.fn();
    const evaluator = new SecurityAlertsEvaluator(
      bursts as never,
      fakeSettings(env),
      redis.redis as never,
      { emit: emitSecurityEvent } as never,
      { securityAlerts: { inc } } as never,
    );
    return { bursts, redis, evaluator, inc };
  };
  const alerts = () => captured.records.filter((r) => r.event === 'security.alert');

  it('the thresholds are runtime settings with whole-number defaults, in one group', () => {
    expect(ALERT_RULES.map((r) => [r.setting, settingDef(r.setting)?.default])).toEqual([
      ['ALERT_SIGNUP_BURST_ADDRESSES', '30'],
      ['ALERT_SAME_MAILBOX_ADDRESSES', '5'],
      ['ALERT_NEW_ACCOUNT_MANY_ADDRESSES', '5'],
      ['ALERT_EXISTING_ACCOUNT_REFUSALS', '20'],
      ['ALERT_ACCOUNT_RATE_LIMIT_REFUSALS', '10'],
      ['ALERT_ACCOUNT_ADMIN_REFUSALS', '5'],
    ]);
    for (const rule of ALERT_RULES) {
      expect(settingDef(rule.setting)).toMatchObject({ type: 'text', group: 'Security alerts' });
      expect(settingDef(rule.setting)?.secret).toBeUndefined();
      // The rows that raised an alert must not raise it again when the quiet period ends.
      expect(rule.quietSeconds).toBeGreaterThanOrEqual(rule.windowSeconds);
    }
  });

  it('asks each question over its own window with its own threshold', async () => {
    const { evaluator, bursts } = setup({ ALERT_SAME_MAILBOX_ADDRESSES: '7' });
    await evaluator.evaluate(now);
    const ago = (s: number) => new Date(now.getTime() - s * 1000);
    expect(bursts.signups).toHaveBeenCalledWith(ago(600));
    expect(bursts.mailboxes).toHaveBeenCalledWith({ since: ago(3600), min: 7, limit: 20 });
    expect(bursts.newAccounts).toHaveBeenCalledWith({
      since: ago(86_400),
      min: 5,
      limit: 20,
      createdSince: ago(7 * 86_400),
    });
    expect(bursts.accounts).toHaveBeenCalledWith({ since: ago(3600), min: 20, limit: 20 });
    expect(bursts.limitHits).toHaveBeenCalledWith({
      since: ago(3600),
      min: 10,
      limit: 20,
      buckets: [
        'email-change:daily',
        'POST /v1/auth/identity/email/change',
        'POST /v1/auth/identity/email/resend-verification',
      ],
    });
    expect(alerts()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a sign-up burst is one event and one warning, and nothing under the threshold is', async () => {
    const { evaluator, bursts, inc } = setup();
    bursts.signups.mockResolvedValue({ addresses: 29, networks: 20, attempts: 60, created: 3 });
    expect(await evaluator.evaluate(now)).toEqual([]);
    bursts.signups.mockResolvedValue({ addresses: 30, networks: 21, attempts: 64, created: 3 });
    const raised = await evaluator.evaluate(now);
    expect(raised).toMatchObject([{ rule: 'signup_burst', count: 30, threshold: 30 }]);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({
      event: 'security.alert',
      outcome: 'failure',
      actorKind: 'system',
      subjectUserId: null,
      ip: null,
      details: {
        rule: 'signup_burst',
        count: 30,
        threshold: 30,
        windowSeconds: 600,
        networks: 21,
        attempts: 64,
        created: 3,
      },
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(
      'security alert: rule=signup_burst count=30 threshold=30 window=600s',
    );
    expect(inc).toHaveBeenCalledWith({ rule: 'signup_burst' });
  });

  it('a wave that goes on is one alert: later passes, and other replicas, stay quiet', async () => {
    const redis = fakeThrottleRedis();
    const first = setup({}, redis);
    const second = setup({}, redis);
    for (const { bursts } of [first, second]) {
      bursts.signups.mockResolvedValue({ addresses: 80, networks: 50, attempts: 200, created: 9 });
    }
    expect(await first.evaluator.evaluate(now)).toHaveLength(1);
    for (let pass = 0; pass < 5; pass++) {
      redis.advance(60_000);
      expect(await first.evaluator.evaluate(now)).toEqual([]);
      expect(await second.evaluator.evaluate(now)).toEqual([]);
    }
    expect(alerts()).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('after the quiet period a wave that is still there is alerted on once more', async () => {
    const { evaluator, bursts, redis } = setup();
    bursts.signups.mockResolvedValue({ addresses: 80, networks: 50, attempts: 200, created: 9 });
    await evaluator.evaluate(now);
    redis.advance(3_600_000);
    expect(await evaluator.evaluate(now)).toHaveLength(1);
    expect(alerts()).toHaveLength(2);
  });

  it('each mailbox and each account is its own subject, named by a hash or an id', async () => {
    const { evaluator, bursts } = setup();
    bursts.mailboxes.mockResolvedValue([
      {
        identifierHash: HASH,
        identifierKind: 'email',
        emailDomain: 'mail.example',
        subjectUserId: 'u-known',
        addresses: 9,
        networks: 9,
        attempts: 14,
        refused: 12,
        lastAt: now,
      },
    ]);
    bursts.newAccounts.mockResolvedValue([
      { subjectUserId: 'u-new', createdAt: now, addresses: 6, networks: 5, signIns: 8, lastAt: now },
    ]);
    bursts.accounts.mockResolvedValue([
      {
        subjectUserId: 'u-known',
        refused: 41,
        addresses: 12,
        networks: 11,
        doors: ['password'],
        reasons: ['bad_credentials'],
        lastAt: now,
      },
      {
        subjectUserId: 'u-other',
        refused: 22,
        addresses: 2,
        networks: 2,
        doors: ['email-code'],
        reasons: ['code_invalid'],
        lastAt: now,
      },
    ]);
    const raised = await evaluator.evaluate(now);
    expect(raised.map((a) => [a.rule, a.subject, a.count])).toEqual([
      ['same_mailbox_many_addresses', HASH, 9],
      ['new_account_many_addresses', 'u-new', 6],
      ['existing_account_refusals', 'u-known', 41],
      ['existing_account_refusals', 'u-other', 22],
    ]);
    expect(alerts().map((r) => [r.details?.rule, r.subjectUserId])).toEqual([
      ['same_mailbox_many_addresses', 'u-known'],
      ['new_account_many_addresses', 'u-new'],
      ['existing_account_refusals', 'u-known'],
      ['existing_account_refusals', 'u-other'],
    ]);
    expect(alerts()[0]!.details).toMatchObject({
      identifierHash: HASH,
      emailDomain: 'mail.example',
      count: 9,
      threshold: 5,
      windowSeconds: 3600,
    });
    expect(alerts()[2]!.details).toMatchObject({ doors: ['password'], reasons: ['bad_credentials'] });
    // The same findings again: nothing new.
    expect(await evaluator.evaluate(now)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it('nothing an alert writes holds an address of a person or of a client', async () => {
    const { evaluator, bursts } = setup();
    bursts.mailboxes.mockResolvedValue([
      {
        identifierHash: HASH,
        identifierKind: 'email',
        // A row can only hold a domain; were an address ever to arrive here, it is not written.
        emailDomain: ADDRESS,
        subjectUserId: null,
        addresses: 9,
        networks: 9,
        attempts: 9,
        refused: 9,
        lastAt: now,
      },
    ]);
    await evaluator.evaluate(now);
    const written = JSON.stringify([captured.lines, captured.records, warn.mock.calls]);
    expect(written).not.toContain(ADDRESS);
    expect(written).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
    expect(alerts()[0]).toMatchObject({ ip: null, ipNet: null });
  });

  it('a threshold of 0 turns its rule off: the question is not even asked', async () => {
    const { evaluator, bursts } = setup({
      ALERT_SIGNUP_BURST_ADDRESSES: '0',
      ALERT_SAME_MAILBOX_ADDRESSES: '0',
      ALERT_NEW_ACCOUNT_MANY_ADDRESSES: '0',
      ALERT_EXISTING_ACCOUNT_REFUSALS: '0',
      ALERT_ACCOUNT_RATE_LIMIT_REFUSALS: '0',
      ALERT_ACCOUNT_ADMIN_REFUSALS: '0',
    });
    bursts.signups.mockResolvedValue({ addresses: 9000, networks: 9000, attempts: 9000, created: 0 });
    expect(await evaluator.evaluate(now)).toEqual([]);
    for (const question of Object.values(bursts)) expect(question).not.toHaveBeenCalled();
    expect(alerts()).toEqual([]);
  });

  it('one rule off leaves the others on', async () => {
    const { evaluator, bursts } = setup({ ALERT_SIGNUP_BURST_ADDRESSES: '0' });
    bursts.accounts.mockResolvedValue([
      { subjectUserId: 'u1', refused: 20, addresses: 1, networks: 1, doors: [], reasons: [], lastAt: now },
    ]);
    expect(await evaluator.evaluate(now)).toMatchObject([{ rule: 'existing_account_refusals' }]);
    expect(bursts.signups).not.toHaveBeenCalled();
  });

  it.each(['', ' ', 'many', '-1', '1.5', '1e3', '10 ', '99999999999'])(
    'a threshold of %p is not a whole number: the default applies, the rule is not off',
    (value) => {
      const { evaluator } = setup({ ALERT_SIGNUP_BURST_ADDRESSES: value });
      const expected = value === '10 ' ? 10 : 30;
      expect(evaluator.threshold(ALERT_RULES[0]!)).toBe(expected);
    },
  );

  it('a question that fails is logged and does not stop the other rules', async () => {
    const { evaluator, bursts } = setup();
    bursts.signups.mockRejectedValue(new Error('connection terminated\n  at somewhere'));
    bursts.accounts.mockResolvedValue([
      { subjectUserId: 'u1', refused: 20, addresses: 1, networks: 1, doors: [], reasons: [], lastAt: now },
    ]);
    expect(await evaluator.evaluate(now)).toMatchObject([{ rule: 'existing_account_refusals' }]);
    expect(warn.mock.calls.map((c) => c[0] as string)).toContain(
      'security alert rule signup_burst not evaluated: connection terminated',
    );
  });

  describe('one replica evaluates', () => {
    it('the pass is taken by whoever gets the lock; the others do nothing until it is gone', async () => {
      const redis = fakeThrottleRedis();
      const a = setup({}, redis);
      const b = setup({}, redis);
      await a.evaluator.tick(now);
      await b.evaluator.tick(now);
      expect(a.bursts.signups).toHaveBeenCalledTimes(1);
      expect(b.bursts.signups).not.toHaveBeenCalled();
      redis.advance(50_000);
      await b.evaluator.tick(now);
      expect(b.bursts.signups).toHaveBeenCalledTimes(1);
    });

    it('without Redis nothing is evaluated and nothing is thrown', async () => {
      const { evaluator, bursts, redis } = setup();
      bursts.signups.mockResolvedValue({ addresses: 80, networks: 50, attempts: 200, created: 9 });
      redis.down();
      await expect(evaluator.tick(now)).resolves.toEqual([]);
      expect(bursts.signups).not.toHaveBeenCalled();
      expect(alerts()).toEqual([]);
    });

    it('Redis going away between the lock and the quiet mark writes no alert', async () => {
      const { evaluator, bursts, redis } = setup();
      bursts.signups.mockImplementation(async () => {
        redis.down();
        return { addresses: 80, networks: 50, attempts: 200, created: 9 };
      });
      await expect(evaluator.tick(now)).resolves.toEqual([]);
      expect(alerts()).toEqual([]);
    });

    it('runs on a timer that does not keep the process alive, and stops with the module', () => {
      jest.useFakeTimers();
      try {
        const { evaluator } = setup();
        const tick = jest.spyOn(evaluator, 'tick').mockResolvedValue([]);
        evaluator.onModuleInit();
        jest.advanceTimersByTime(180_000);
        expect(tick).toHaveBeenCalledTimes(3);
        evaluator.onModuleDestroy();
        jest.advanceTimersByTime(180_000);
        expect(tick).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
