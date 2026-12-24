import { Logger } from '@nestjs/common';
import { settingDef } from '../../settings/settings.registry';
import { fakeSettings } from '../../settings/settings.test-fixture';
import { SIGN_IN_DOORS, SignInPressureService } from '../sign-in-pressure.service';
import { fakeThrottleRedis } from '../throttle.test-fixture';

/**
 * Attempts spread over many addresses stay under every per-address,
 * per-network and per-account limit; they add up only at the sign-in method
 * itself. The method counts the distinct addresses it refused and, when the
 * mode is on, holds callers it has never seen sign in. People who have signed
 * in from their address or device are not held, so the counter cannot be
 * filled to lock them out.
 */
const ON = {
  SIGNIN_MANY_ADDRESSES_ENABLED: 'true',
  SIGNIN_MANY_ADDRESSES_THRESHOLD: '5',
  SIGNIN_MANY_ADDRESSES_WINDOW: '10m',
};
const address = (n: number): string => `198.51.100.${n}`;
const STRANGER = { address: '203.0.113.9' };

function build(env: Record<string, string | undefined> = ON) {
  const store = fakeThrottleRedis();
  const service = new SignInPressureService(fakeSettings(env), store.redis);
  /** `count` refused attempts, each from its own address, `gapMs` apart. */
  const refuseFrom = async (
    count: number,
    gapMs = 0,
    door: (typeof SIGN_IN_DOORS)[number] = 'password',
  ) => {
    for (let n = 1; n <= count; n++) {
      await service.recordRefusal(door, { address: address(n) });
      if (gapMs) {
        store.advance(gapMs);
        jest.advanceTimersByTime(gapMs);
      }
    }
  };
  return { service, store, refuseFrom };
}

describe('a sign-in method refusing many addresses', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    warn.mockRestore();
  });

  it('is a runtime setting, off by default, with a threshold and a window', () => {
    expect(settingDef('SIGNIN_MANY_ADDRESSES_ENABLED')).toMatchObject({ type: 'flag' });
    expect(settingDef('SIGNIN_MANY_ADDRESSES_ENABLED')?.default).toBeUndefined();
    expect(settingDef('SIGNIN_MANY_ADDRESSES_THRESHOLD')?.default).toBe('50');
    expect(settingDef('SIGNIN_MANY_ADDRESSES_WINDOW')?.default).toBe('10m');
    expect(build({}).service.config()).toEqual({
      enabled: false,
      threshold: 50,
      windowSeconds: 600,
    });
  });

  it('off (the default): nobody is held, however many addresses were refused', async () => {
    const { service, refuseFrom } = build({ SIGNIN_MANY_ADDRESSES_THRESHOLD: '5' });
    await refuseFrom(40);
    expect(await service.heldFor('password', STRANGER)).toBeNull();
  });

  it('off: the count is still kept and logged as not enforced', async () => {
    const { refuseFrom } = build({ SIGNIN_MANY_ADDRESSES_THRESHOLD: '5' });
    await refuseFrom(6);
    const lines = warn.mock.calls.map(
      ([line]) => JSON.parse(String(line)) as Record<string, unknown>,
    );
    expect(lines).toEqual([
      expect.objectContaining({
        event: 'rate_limit.door_pressure',
        door: 'password',
        distinctAddresses: 5,
        enforced: false,
      }),
    ]);
  });

  it('on, under the threshold: a caller never seen before goes through', async () => {
    const { service, refuseFrom } = build();
    await refuseFrom(4);
    expect(await service.heldFor('password', STRANGER)).toBeNull();
  });

  it('on, at the threshold: a caller never seen before is held, with the seconds to wait', async () => {
    const { service, refuseFrom } = build();
    await refuseFrom(5);
    const retryAfter = await service.heldFor('password', STRANGER);
    expect(retryAfter).toBe(600);
  });

  it('counts an address once, however often it is refused', async () => {
    const { service } = build();
    for (let i = 0; i < 50; i++) await service.recordRefusal('password', { address: address(1) });
    expect(await service.heldFor('password', STRANGER)).toBeNull();
  });

  it('does not count callers whose address cannot be read as one address', async () => {
    const { service, store } = build();
    for (let i = 0; i < 50; i++) await service.recordRefusal('password', { address: 'unknown' });
    expect(store.keys()).toEqual([]);
    expect(await service.heldFor('password', STRANGER)).toBeNull();
  });

  it('holds one method only: the others keep their own count', async () => {
    const { service, refuseFrom } = build();
    await refuseFrom(5, 0, 'otp');
    expect(await service.heldFor('otp', STRANGER)).not.toBeNull();
    expect(await service.heldFor('password', STRANGER)).toBeNull();
    expect(await service.heldFor('passkey', STRANGER)).toBeNull();
  });

  it('lets through an address that signed in successfully before', async () => {
    const { service, refuseFrom } = build();
    await service.recordSuccess({ address: '192.0.2.44' });
    await refuseFrom(20);
    expect(await service.heldFor('password', { address: '192.0.2.44' })).toBeNull();
    expect(await service.heldFor('password', STRANGER)).not.toBeNull();
  });

  it('lets through a device that signed in successfully before, from a new address', async () => {
    const { service, refuseFrom } = build();
    await service.recordSuccess({ address: '192.0.2.44', deviceId: 'device-a' });
    await refuseFrom(20);
    expect(
      await service.heldFor('password', { address: '192.0.2.200', deviceId: 'device-a' }),
    ).toBeNull();
    expect(
      await service.heldFor('password', { address: '192.0.2.200', deviceId: 'device-b' }),
    ).not.toBeNull();
  });

  it('a device id that never completed a sign-in is not known', async () => {
    const { service, refuseFrom, store } = build();
    await refuseFrom(5);
    expect(await service.heldFor('password', { ...STRANGER, deviceId: 'made-up' })).not.toBeNull();
    // The device id itself is not a Redis key.
    await service.recordSuccess({ address: 'unknown', deviceId: 'device-a' });
    expect(store.keys().join(' ')).not.toContain('device-a');
  });

  it('forgets a known caller after 30 days without a sign-in', async () => {
    const { service, refuseFrom, store } = build();
    await service.recordSuccess({ address: '192.0.2.44' });
    store.advance(30 * 24 * 3600 * 1000 + 1);
    jest.advanceTimersByTime(30 * 24 * 3600 * 1000 + 1);
    await refuseFrom(5);
    expect(await service.heldFor('password', { address: '192.0.2.44' })).not.toBeNull();
  });

  it('stops holding once the rate falls: Retry-After is when enough addresses leave the window', async () => {
    const { service, store, refuseFrom } = build();
    // Seven addresses, one a minute: at t = 7 min the window holds 7, threshold 5.
    await refuseFrom(7, 60_000);
    // Under 5 means three must leave; the third was seen at t = 2 min and leaves at t = 12 min.
    expect(await service.heldFor('password', STRANGER)).toBe(300);

    store.advance(299_000);
    jest.advanceTimersByTime(299_000);
    expect(await service.heldFor('password', STRANGER)).toBe(1);
    store.advance(1_000);
    jest.advanceTimersByTime(1_000);
    expect(await service.heldFor('password', STRANGER)).toBeNull();
  });

  it('logs a method over its threshold at most once a minute, with counts and no address', async () => {
    const { refuseFrom } = build();
    await refuseFrom(30);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      event: 'rate_limit.door_pressure',
      enforced: true,
      threshold: 5,
      windowSeconds: 600,
    });
    expect(line).not.toContain('198.51.100');
  });

  it('a threshold that is not a whole number of at least 1 falls back to the default', () => {
    for (const bad of ['0', '-3', 'many', '']) {
      expect(
        build({ ...ON, SIGNIN_MANY_ADDRESSES_THRESHOLD: bad }).service.config().threshold,
      ).toBe(50);
    }
  });
});

describe('the many-addresses counter when Redis does not answer', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('fails open: nobody is held, nothing throws, and it is logged', async () => {
    const { service, store, refuseFrom } = build();
    await refuseFrom(20);
    store.down();
    await expect(service.heldFor('password', STRANGER)).resolves.toBeNull();
    await expect(service.recordRefusal('password', STRANGER)).resolves.toBeUndefined();
    await expect(service.recordSuccess(STRANGER)).resolves.toBeUndefined();
    const events = warn.mock.calls.map(
      ([line]) => JSON.parse(String(line)) as { event: string; fallback?: string },
    );
    expect(
      events
        .filter((e) => e.event === 'rate_limit.store_unavailable')
        .every((e) => e.fallback === 'open'),
    ).toBe(true);
    expect(events.filter((e) => e.event === 'rate_limit.store_unavailable')).toHaveLength(3);
  });
});
