import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OperatorPasskeyGate } from '../operator-passkey-gate.service';
import { SettingsAdminController } from '../settings-admin.controller';
import type { SettingsAdminService } from '../settings-admin.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../../auth/authenticated-user';
import { fakeSettings } from '../../common/settings/settings.test-fixture';

const FLAG = 'OPERATOR_REQUIRES_PASSKEY';

function build(opts: { superadminsWithPasskey: number; env?: Record<string, string> }) {
  const count = jest.fn().mockResolvedValue(opts.superadminsWithPasskey);
  const gate = new OperatorPasskeyGate(
    { user: { count } } as unknown as PrismaService,
    fakeSettings({}),
    { get: (k: string) => opts.env?.[k] } as unknown as ConfigService,
  );
  const settings = { set: jest.fn().mockResolvedValue({}), reset: jest.fn().mockResolvedValue({}) };
  const controller = new SettingsAdminController(settings as unknown as SettingsAdminService, gate);
  return { gate, controller, settings, count };
}

const admin = (passkeyAt: Date | null) =>
  ({
    kind: 'user',
    userId: 'u1',
    did: 'did:key:a',
    metadata: { roles: ['superadmin'] },
    scope: new Set(),
    passkeyAt,
  }) as unknown as AuthenticatedUser;
const fresh = () => new Date(Date.now() - 60_000);

/**
 * Issue #363: turning OPERATOR_REQUIRES_PASSKEY on must not lock every
 * operator out of the platform and of the switch itself.
 */
describe('OPERATOR_REQUIRES_PASSKEY cannot be turned on into a lock-out', () => {
  it('refused when the admin is not in a fresh passkey session', async () => {
    const { controller, settings, count } = build({ superadminsWithPasskey: 3 });
    await expect(controller.set(FLAG, { value: 'true' }, admin(null))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    const stale = new Date(Date.now() - 13 * 3600 * 1000);
    await expect(controller.set(FLAG, { value: 'true' }, admin(stale))).rejects.toMatchObject({
      response: { error: 'passkey_step_up_required' },
    });
    expect(count).not.toHaveBeenCalled();
    expect(settings.set).not.toHaveBeenCalled();
  });

  it('refused for a machine token, which can perform no passkey ceremony', async () => {
    const { controller, settings } = build({ superadminsWithPasskey: 3 });
    const machine = {
      kind: 'machine',
      scope: new Set(['admin']),
      companyId: null,
    } as unknown as AuthenticatedUser;
    await expect(controller.set(FLAG, { value: 'true' }, machine)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(settings.set).not.toHaveBeenCalled();
  });

  it('refused when no superadmin account has a passkey', async () => {
    const { controller, settings, count } = build({ superadminsWithPasskey: 0 });
    await expect(controller.set(FLAG, { value: 'true' }, admin(fresh()))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(count).toHaveBeenCalledWith({
      where: expect.objectContaining({ passkeys: { some: {} } }),
    });
    expect(settings.set).not.toHaveBeenCalled();
  });

  it('turned on from a fresh passkey session when a superadmin has a passkey', async () => {
    const { controller, settings } = build({ superadminsWithPasskey: 1 });
    await controller.set(FLAG, { value: 'true' }, admin(fresh()));
    expect(settings.set).toHaveBeenCalledWith(FLAG, 'true', 'did:key:a');
  });

  it('turning it off, and any other setting, is never held', async () => {
    const { controller, settings, count } = build({ superadminsWithPasskey: 0 });
    await controller.set(FLAG, { value: 'false' }, admin(null));
    await controller.set('RAR_ENABLED', { value: 'true' }, admin(null));
    await controller.reset(FLAG, admin(null));
    expect(settings.set).toHaveBeenCalledTimes(2);
    expect(settings.reset).toHaveBeenCalledTimes(1);
    expect(count).not.toHaveBeenCalled();
  });

  it('a reset that falls back to an environment "true" is held like turning it on', async () => {
    const { controller, settings } = build({ superadminsWithPasskey: 1, env: { [FLAG]: 'true' } });
    await expect(controller.reset(FLAG, admin(null))).rejects.toBeInstanceOf(ForbiddenException);
    expect(settings.reset).not.toHaveBeenCalled();
    await controller.reset(FLAG, admin(fresh()));
    expect(settings.reset).toHaveBeenCalledTimes(1);
  });
});
