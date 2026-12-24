import type { Request } from 'express';
import { DeviceRequestGuard, MAX_DEVICE_REQUESTS, MAX_USER_CODE_MISSES } from '../device-request-guard.service';
import { DeviceApprovalTicketService } from '../device-approval-ticket.service';
import { OAuthDeviceApprovalController } from '../oauth-device-approval.controller';
import { OAuthRequestController } from '../oauth-request.controller';

function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    getDel: jest.fn(async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    }),
    incrWithTtl: jest.fn(async (k: string) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    }),
  };
}

/**
 * RFC 8628 §5.1/§5.2: an 8-letter user code is only safe with a cap on
 * guesses, and the person approving must be able to tell a request that is
 * not theirs.
 */
describe('device flow: guesses are capped and the approval screen says where the request came from', () => {
  function setup(row: Record<string, unknown> | null) {
    const redis = fakeRedis();
    const guard = new DeviceRequestGuard(redis as never);
    const deviceFlow = {
      findByUserCode: jest.fn(async () => row),
      approve: jest.fn(async () => ({ status: 'approved' })),
      deny: jest.fn(),
      issue: jest.fn(async () => ({ user_code: 'BCDF-GHJK', device_code: 'd' })),
    };
    const registry = {
      validateClient: jest.fn(async () => ({ clientId: 'dcr_x', name: 'INITE Billing', firstParty: false })),
      validateGrantType: jest.fn(),
    };
    const controller = new OAuthRequestController(
      registry as never,
      {} as never,
      deviceFlow as never,
      {} as never,
      {} as never,
      guard,
    );
    const approval = new OAuthDeviceApprovalController(
      deviceFlow as never,
      guard,
      new DeviceApprovalTicketService(redis as never),
      registry as never,
    );
    return { controller, approval, guard, deviceFlow };
  }
  const from = (ip: string) =>
    ({ ip, headers: {}, session: { userId: 'u1' }, sessionID: 's1', user: { userId: 'u1' } }) as unknown as Request;
  const PENDING = { userCode: 'BCDF-GHJK', clientId: 'dcr_x', status: 'pending', expiresAt: new Date(Date.now() + 60_000) };

  it('locks a network out of the lookup and the approval after ten wrong codes', async () => {
    const { controller, approval, deviceFlow } = setup(null);
    for (let i = 0; i < MAX_USER_CODE_MISSES; i++) {
      await expect(controller.deviceVerify('ZZZZ-ZZZZ', from('203.0.113.7'))).rejects.toMatchObject({ status: 400 });
    }
    deviceFlow.findByUserCode.mockResolvedValue(PENDING as never);
    // Same /24, another address: still locked, even for a code that exists.
    await expect(controller.deviceVerify('BCDF-GHJK', from('203.0.113.99'))).rejects.toMatchObject({ status: 429 });
    await expect(
      approval.request(from('203.0.113.99'), { user_code: 'BCDF-GHJK' }),
    ).rejects.toMatchObject({ status: 429 });
    expect(deviceFlow.approve).not.toHaveBeenCalled();
    // Someone elsewhere typing their own code is not affected.
    await expect(controller.deviceVerify('BCDF-GHJK', from('198.51.100.9'))).resolves.toMatchObject({
      user_code: 'BCDF-GHJK',
    });
  });

  it('counts a wrong code sent to the approval screen as a guess too', async () => {
    const { approval, guard } = setup(null);
    const noteMiss = jest.spyOn(guard, 'noteMiss');
    await expect(
      approval.request(from('203.0.113.7'), { user_code: 'ZZZZ-ZZZZ' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(noteMiss).toHaveBeenCalledWith('203.0.113.7');
  });

  it('shows the requesting address and marks a client that is not INITE\'s own as unverified, whatever its name', async () => {
    const { controller } = setup(PENDING);
    await controller.deviceAuthorization('dcr_x', { scope: 'openid' }, from('192.0.2.44'));
    await expect(controller.deviceVerify('BCDF-GHJK', from('198.51.100.9'))).resolves.toMatchObject({
      client_name: 'INITE Billing',
      client_verified: false,
      requested_from: '192.0.2.44',
    });
  });

  it('caps the device requests one network may start', async () => {
    const { controller } = setup(PENDING);
    for (let i = 0; i < MAX_DEVICE_REQUESTS; i++) {
      await controller.deviceAuthorization('dcr_x', {}, from('2001:db8:1:2::1'));
    }
    await expect(controller.deviceAuthorization('dcr_x', {}, from('2001:db8:1:2:ffff::2'))).rejects.toMatchObject({
      status: 429,
    });
  });
});
