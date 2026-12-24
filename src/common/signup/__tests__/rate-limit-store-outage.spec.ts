import { Logger } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { OAuthAuditService } from '../../../audit/oauth-audit.service';
import { IpFloodGuard } from '../../../auth/guards/ip-flood.guard';
import { LoginSubnetGuard } from '../../../auth/guards/login-subnet.guard';
import { requestContext } from '../../request-context';
import { fakeSettings } from '../../settings/settings.test-fixture';
import { fakeThrottleRedis } from '../../throttle/throttle.test-fixture';
import { SignupPolicyService } from '../signup-policy.service';
import { SubnetRateLimiter } from '../subnet-rate-limiter.service';

/**
 * What the Redis-backed limits do when Redis does not answer. Creating an
 * account fails closed: an account made while nothing is counted is made
 * outside every quota and stays. Signing in fails open: refusing everyone
 * because a counter is away locks out the people the limits protect.
 */
function build(env: Record<string, string | undefined> = {}) {
  const store = fakeThrottleRedis();
  const audit = { record: jest.fn(async () => undefined) } as unknown as OAuthAuditService;
  const limiter = () => new SubnetRateLimiter(fakeSettings(env), store.redis, audit);
  return { store, limiter, audit };
}
const http = (req: Record<string, unknown>): ExecutionContext =>
  ({ switchToHttp: () => ({ getRequest: () => req }) }) as unknown as ExecutionContext;

describe('the sign-up quota is one count for every instance', () => {
  it('SIGNUP_GLOBAL_HOURLY_LIMIT holds across instances and across a restart', async () => {
    const { limiter } = build({ SIGNUP_GLOBAL_HOURLY_LIMIT: '4' });
    const a = limiter();
    const b = limiter();
    await a.consumeGlobalSignup('password');
    await b.consumeGlobalSignup('email-code');
    await a.consumeGlobalSignup('wallet');
    await b.consumeGlobalSignup('telegram');
    const restarted = limiter();
    await expect(restarted.consumeGlobalSignup('password')).rejects.toMatchObject({
      status: 429,
      response: { error: 'signup_rate_limited' },
    });
  });

  it('the hour ends and accounts can be created again', async () => {
    const { limiter, store } = build({ SIGNUP_GLOBAL_HOURLY_LIMIT: '1' });
    await limiter().consumeGlobalSignup('password');
    await expect(limiter().consumeGlobalSignup('password')).rejects.toMatchObject({ status: 429 });
    store.advance(3600_001);
    await expect(limiter().consumeGlobalSignup('password')).resolves.toBeUndefined();
  });
});

describe('when Redis does not answer', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('no account is created: the overall quota refuses with 503', async () => {
    const { limiter, store } = build();
    store.down();
    await expect(limiter().consumeGlobalSignup('password')).rejects.toMatchObject({
      status: 503,
      response: { error: 'signup_unavailable' },
    });
  });

  it('no account is created: the per-network quota refuses with 503', async () => {
    const { limiter, store } = build();
    store.down();
    await expect(limiter().consume('signup', '203.0.113.7')).rejects.toMatchObject({
      status: 503,
      response: { error: 'signup_unavailable' },
    });
  });

  it('every self-service door asks the policy, and the policy refuses', async () => {
    const { limiter, store } = build();
    store.down();
    const policy = new SignupPolicyService(fakeSettings({}), limiter());
    for (const door of [
      'password',
      'email-code',
      'magic-link',
      'wallet',
      'telegram',
      'federation',
    ] as const) {
      await expect(
        requestContext.run({ requestId: 'r', ip: '203.0.113.7' }, () => policy.countSignup(door)),
      ).rejects.toMatchObject({ status: 503 });
      // Outside a request no network is counted; the overall quota still refuses.
      await expect(policy.countSignup(door)).rejects.toMatchObject({ status: 503 });
    }
  });

  it('a quota an operator turned off asks Redis nothing and refuses nothing', async () => {
    const { limiter, store } = build({ SIGNUP_GLOBAL_HOURLY_LIMIT: '0', SIGNUP_SUBNET_LIMIT: '0' });
    store.down();
    await expect(limiter().consumeGlobalSignup('password')).resolves.toBeUndefined();
    await expect(limiter().consume('signup', '203.0.113.7')).resolves.toBeUndefined();
  });

  it('sign-in goes on: the per-network sign-in limit lets the attempt through', async () => {
    const { limiter, store } = build({ LOGIN_SUBNET_LIMIT: '1' });
    store.down();
    const guard = new LoginSubnetGuard(limiter());
    for (let i = 0; i < 5; i++) {
      await expect(guard.canActivate(http({ ip: '203.0.113.7' }))).resolves.toBe(true);
    }
  });

  it('sign-in goes on: the distinct-accounts-per-address guard lets the attempt through', async () => {
    const { store, audit } = build();
    store.down();
    const guard = new IpFloodGuard(store.redis, audit);
    await expect(
      guard.canActivate(http({ ip: '203.0.113.7', body: { email: 'a@example.com' }, headers: {} })),
    ).resolves.toBe(true);
  });

  it('says so in the log under one event name, with how it failed: closed or open', async () => {
    const { limiter, store } = build();
    store.down();
    await limiter()
      .consumeGlobalSignup('password')
      .catch(() => undefined);
    await limiter().consume('login', '203.0.113.7');
    const lines = warn.mock.calls.map(
      ([line]) => JSON.parse(String(line)) as Record<string, unknown>,
    );
    expect(lines).toEqual([
      expect.objectContaining({
        event: 'rate_limit.store_unavailable',
        fallback: 'closed',
        step: 'signup',
      }),
      expect.objectContaining({
        event: 'rate_limit.store_unavailable',
        fallback: 'open',
        step: 'login_network',
      }),
    ]);
    expect(JSON.stringify(lines)).not.toContain('203.0.113');
  });
});

describe('when Redis answers, the limits are what they were', () => {
  it('the per-network sign-in limit still refuses past its limit', async () => {
    const { limiter } = build({ LOGIN_SUBNET_LIMIT: '2' });
    const guard = new LoginSubnetGuard(limiter());
    await guard.canActivate(http({ ip: '203.0.113.7' }));
    await guard.canActivate(http({ ip: '203.0.113.8' }));
    await expect(guard.canActivate(http({ ip: '203.0.113.9' }))).rejects.toMatchObject({
      status: 429,
    });
  });
});
