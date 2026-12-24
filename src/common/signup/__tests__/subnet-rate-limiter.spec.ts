import 'reflect-metadata';
import { subnetOf } from '../../ip-subnet';
import { settingDef } from '../../settings/settings.registry';
import { requestContext } from '../../request-context';
import { fakeSubnetLimiter } from '../signup-policy.test-fixture';
import { SignupPolicyService } from '../signup-policy.service';
import { fakeSettings } from '../../settings/settings.test-fixture';
import { AuthController } from '../../../auth/auth.controller';
import { LoginSubnetGuard } from '../../../auth/guards/login-subnet.guard';

/**
 * Registration and password sign-in are limited per network, not only per
 * address: a caller who takes a new address of the same /24 (or of the /64
 * every IPv6 line owns) for each attempt stays under every per-address limit.
 */
describe('the network an address is counted in', () => {
  it('is the /24 of an IPv4 address', () => {
    expect(subnetOf('203.0.113.7')).toBe('203.0.113.0/24');
    expect(subnetOf('203.0.113.250')).toBe('203.0.113.0/24');
    expect(subnetOf('203.0.114.7')).toBe('203.0.114.0/24');
    expect(subnetOf('::ffff:203.0.113.7')).toBe('203.0.113.0/24');
  });

  it('is the /64 of an IPv6 address, however it is written', () => {
    expect(subnetOf('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(subnetOf('2001:0DB8:0001:0002::1')).toBe('2001:db8:1:2::/64');
    expect(subnetOf('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(subnetOf('2001:db8:1:3::1')).toBe('2001:db8:1:3::/64');
    expect(subnetOf('[2001:db8:1:2::9]')).toBe('2001:db8:1:2::/64');
    expect(subnetOf('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(subnetOf('64:ff9b::203.0.113.7')).toBe('64:ff9b:0:0::/64');
    expect(subnetOf('::1')).toBe('0:0:0:0::/64');
  });

  it('is nothing for what is not an address', () => {
    expect(subnetOf('unknown')).toBeNull();
    expect(subnetOf('')).toBeNull();
    expect(subnetOf(undefined)).toBeNull();
  });
});

describe('limits per network', () => {
  it('ships sensible defaults as runtime settings', () => {
    expect(settingDef('SIGNUP_SUBNET_LIMIT')?.default).toBe('10');
    expect(settingDef('SIGNUP_SUBNET_WINDOW')?.default).toBe('1h');
    expect(settingDef('LOGIN_SUBNET_LIMIT')?.default).toBe('100');
    expect(settingDef('LOGIN_SUBNET_WINDOW')?.default).toBe('10m');
    const { limiter } = fakeSubnetLimiter();
    expect(limiter.bounds('signup')).toEqual({ limit: 10, windowSeconds: 3600 });
    expect(limiter.bounds('login')).toEqual({ limit: 100, windowSeconds: 600 });
  });

  it('refuses the eleventh registration of a /24 inside the window, whatever the address', async () => {
    const { limiter, redis, events } = fakeSubnetLimiter();
    for (let i = 1; i <= 10; i++) await limiter.consume('signup', `203.0.113.${i}`);
    await expect(limiter.consume('signup', '203.0.113.200')).rejects.toMatchObject({
      status: 429,
      response: { error: 'subnet_rate_limited' },
    });
    // The neighbouring network and the sign-in bucket are untouched.
    await expect(limiter.consume('signup', '203.0.114.1')).resolves.toBeUndefined();
    await expect(limiter.consume('login', '203.0.113.200')).resolves.toBeUndefined();
    expect(redis.ttls.get('subnet:signup:203.0.113.0/24')).toBe(3600);
    expect(events).toEqual([
      expect.objectContaining({ event: 'auth.flood.subnet_blocked.signup', success: false }),
    ]);
  });

  it('counts a whole IPv6 /64 as one caller', async () => {
    const { limiter } = fakeSubnetLimiter({ SIGNUP_SUBNET_LIMIT: '2' });
    await limiter.consume('signup', '2001:db8:1:2::1');
    await limiter.consume('signup', '2001:db8:1:2:ffff:ffff:ffff:ffff');
    await expect(limiter.consume('signup', '2001:db8:1:2:1234::5')).rejects.toMatchObject({
      status: 429,
    });
    await expect(limiter.consume('signup', '2001:db8:1:3::1')).resolves.toBeUndefined();
  });

  it('follows the settings at runtime; 0 turns a limit off; nonsense falls back to the default', async () => {
    const env: Record<string, string | undefined> = { LOGIN_SUBNET_LIMIT: '1', LOGIN_SUBNET_WINDOW: '30s' };
    const { limiter, redis } = fakeSubnetLimiter(env);
    expect(limiter.bounds('login')).toEqual({ limit: 1, windowSeconds: 30 });
    await limiter.consume('login', '198.51.100.1');
    await expect(limiter.consume('login', '198.51.100.2')).rejects.toMatchObject({ status: 429 });
    env.LOGIN_SUBNET_LIMIT = '0';
    await expect(limiter.consume('login', '198.51.100.3')).resolves.toBeUndefined();
    // Nothing was counted while the limit was off.
    expect(redis.counts.get('subnet:login:198.51.100.0/24')).toBe(2);
    env.LOGIN_SUBNET_LIMIT = 'lots';
    env.LOGIN_SUBNET_WINDOW = 'soon';
    expect(limiter.bounds('login')).toEqual({ limit: 100, windowSeconds: 600 });
  });

  it('does not count a caller whose address is unknown', async () => {
    const { limiter, redis } = fakeSubnetLimiter({ SIGNUP_SUBNET_LIMIT: '1' });
    for (let i = 0; i < 5; i++) await limiter.consume('signup', 'unknown');
    expect(redis.counts.size).toBe(0);
  });

  it('a sign-up is counted against the address of the request it came in', async () => {
    const { limiter } = fakeSubnetLimiter({ SIGNUP_SUBNET_LIMIT: '1' });
    const policy = new SignupPolicyService(fakeSettings({}), limiter);
    const from = (ip: string) =>
      requestContext.run({ requestId: 'r', ip }, () => policy.countSignup());
    await from('192.0.2.10');
    await expect(from('192.0.2.99')).rejects.toMatchObject({ status: 429 });
    await expect(from('192.0.3.10')).resolves.toBeUndefined();
    // Outside a request (a script) nothing is counted.
    await expect(policy.countSignup()).resolves.toBeUndefined();
  });

  it('password sign-in runs the network guard, with the address the middleware resolved', async () => {
    const guards = Reflect.getMetadata('__guards__', AuthController.prototype.loginWithPassword);
    expect(guards).toContain(LoginSubnetGuard);

    const { limiter } = fakeSubnetLimiter({ LOGIN_SUBNET_LIMIT: '1' });
    const guard = new LoginSubnetGuard(limiter);
    const ctx = (ip: string) =>
      ({
        switchToHttp: () => ({
          // A header the caller wrote is never read.
          getRequest: () => ({ ip, headers: { 'x-forwarded-for': '10.9.8.7' } }),
        }),
      }) as never;
    await expect(guard.canActivate(ctx('198.51.100.1'))).resolves.toBe(true);
    await expect(guard.canActivate(ctx('198.51.100.77'))).rejects.toMatchObject({ status: 429 });
  });
});
