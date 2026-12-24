import type { Request } from 'express';
import { DeviceApprovalTicketService } from '../device-approval-ticket.service';
import { DeviceRequestGuard } from '../device-request-guard.service';
import { OAuthDeviceApprovalController } from '../oauth-device-approval.controller';

function fakeRedis() {
  const store = new Map<string, string>();
  return {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    getDel: jest.fn(async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    }),
    incrWithTtl: jest.fn(async () => 1),
  };
}

/**
 * RFC 8628 §3.3 and §5.4: the person approves a device in a browser where
 * they are signed in, after seeing which application asks, for what, and the
 * code they are confirming. The approval is an answer to that screen: it
 * needs the ticket the screen was given, from the session it was given to.
 */
describe('a device is approved only by the browser session that was shown the request', () => {
  const PENDING = {
    userCode: 'BCDF-GHJK',
    clientId: 'device-client',
    scope: 'openid profile',
    resource: 'https://rs.example',
    status: 'pending',
    expiresAt: new Date(Date.now() + 60_000),
  };

  function setup(row: Record<string, unknown> | null = PENDING) {
    const redis = fakeRedis();
    const deviceFlow = {
      findByUserCode: jest.fn(async () => row),
      approve: jest.fn(async () => ({ status: 'approved' })),
      deny: jest.fn(),
    };
    const registry = {
      validateClient: jest.fn(async () => ({ clientId: 'device-client', name: 'A device', firstParty: false })),
    };
    const controller = new OAuthDeviceApprovalController(
      deviceFlow as never,
      new DeviceRequestGuard(redis as never),
      new DeviceApprovalTicketService(redis as never),
      registry as never,
    );
    return { controller, deviceFlow };
  }

  /** A browser session of `userId`; `sessionId: null` is a bearer token with no session. */
  const browser = (userId: string, sessionId: string | null = 's1', session: object = {}) =>
    ({
      ip: '198.51.100.9',
      headers: {},
      user: { userId },
      ...(sessionId ? { sessionID: sessionId, session: { userId, ...session } } : { session: {} }),
    }) as unknown as Request;

  it('shows the application, the scopes and the code, and hands out a ticket', async () => {
    const { controller } = setup();
    const shown = await controller.request(browser('u1'), { user_code: 'bcdf-ghjk' });
    expect(shown).toMatchObject({
      user_code: 'BCDF-GHJK',
      client_id: 'device-client',
      client_name: 'A device',
      client_verified: false,
      scope: 'openid profile',
      resource: 'https://rs.example',
    });
    expect(shown.ticket).toEqual(expect.any(String));
  });

  it('approves the request the ticket was issued for, once', async () => {
    const { controller, deviceFlow } = setup();
    const { ticket } = await controller.request(browser('u1'), { user_code: 'BCDF-GHJK' });
    await expect(controller.approve(browser('u1'), { ticket, decision: 'approve' })).resolves.toEqual({
      status: 'approved',
    });
    expect(deviceFlow.approve).toHaveBeenCalledWith(
      expect.objectContaining({ userCode: 'BCDF-GHJK', userId: 'u1' }),
    );
    await expect(controller.approve(browser('u1'), { ticket, decision: 'approve' })).rejects.toMatchObject({
      status: 400,
    });
    expect(deviceFlow.approve).toHaveBeenCalledTimes(1);
  });

  it('refuses a bearer token that has no browser session, at both steps', async () => {
    const { controller, deviceFlow } = setup();
    const tokenOnly = browser('u1', null);
    await expect(controller.request(tokenOnly, { user_code: 'BCDF-GHJK' })).rejects.toMatchObject({
      status: 401,
    });
    const { ticket } = await controller.request(browser('u1'), { user_code: 'BCDF-GHJK' });
    await expect(controller.approve(tokenOnly, { ticket, decision: 'approve' })).rejects.toMatchObject({
      status: 401,
    });
    expect(deviceFlow.approve).not.toHaveBeenCalled();
  });

  it('refuses an approval that names a user code and carries no ticket', async () => {
    const { controller, deviceFlow } = setup();
    await expect(
      controller.approve(browser('u1'), { user_code: 'BCDF-GHJK', decision: 'approve' } as never),
    ).rejects.toMatchObject({ status: 400 });
    expect(deviceFlow.approve).not.toHaveBeenCalled();
  });

  it('refuses a ticket from another session or another account, and spends it', async () => {
    const { controller, deviceFlow } = setup();
    const first = await controller.request(browser('u1'), { user_code: 'BCDF-GHJK' });
    await expect(
      controller.approve(browser('u1', 's2'), { ticket: first.ticket, decision: 'approve' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      controller.approve(browser('u1'), { ticket: first.ticket, decision: 'approve' }),
    ).rejects.toMatchObject({ status: 400 });
    const second = await controller.request(browser('u1'), { user_code: 'BCDF-GHJK' });
    await expect(
      controller.approve(browser('u2'), { ticket: second.ticket, decision: 'approve' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(deviceFlow.approve).not.toHaveBeenCalled();
  });

  it('denies through the ticket too, and takes no other answer', async () => {
    const { controller, deviceFlow } = setup();
    const { ticket } = await controller.request(browser('u1'), { user_code: 'BCDF-GHJK' });
    await expect(
      controller.approve(browser('u1'), { ticket, decision: 'yes' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(controller.approve(browser('u1'), { ticket, decision: 'deny' })).resolves.toEqual({
      status: 'denied',
    });
    expect(deviceFlow.deny).toHaveBeenCalledWith('BCDF-GHJK');
    expect(deviceFlow.approve).not.toHaveBeenCalled();
  });

  it('hands out no ticket for a request that was already answered', async () => {
    const { controller } = setup({ ...PENDING, status: 'approved' });
    await expect(controller.request(browser('u1'), { user_code: 'BCDF-GHJK' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('passes on the passkey ceremony of the approving session only', async () => {
    const { controller, deviceFlow } = setup();
    const at = Math.floor(Date.now() / 1000);
    const withPasskey = browser('u1', 's1', { amr: ['fido'], passkeyAuth: { userId: 'u1', at } });
    const { ticket } = await controller.request(withPasskey, { user_code: 'BCDF-GHJK' });
    await controller.approve(withPasskey, { ticket, decision: 'approve' });
    expect(deviceFlow.approve).toHaveBeenCalledWith(
      expect.objectContaining({ passkeyAt: new Date(at * 1000) }),
    );
  });
});
