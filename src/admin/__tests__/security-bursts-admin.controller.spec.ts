import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AdminGuard } from '../../auth/guards/admin.guard';
import { SuperadminGuard } from '../../auth/guards/superadmin.guard';
import { SecurityBurstsAdminController } from '../security-bursts-admin.controller';

/**
 * The burst questions an operator asks of the security events. That a
 * stranger cannot reach them is proved over HTTP with every other admin
 * route (a-stranger-cannot.spec.ts) and end to end
 * (test/e2e/security-bursts.e2e-spec.ts); here: who they are for, and what
 * the query may say.
 */
describe('GET /v1/admin/security-events/bursts/*', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  beforeEach(() => jest.useFakeTimers().setSystemTime(now));
  afterEach(() => jest.useRealTimers());

  const setup = () => {
    const bursts = {
      sources: jest.fn().mockResolvedValue([]),
      mailboxes: jest.fn().mockResolvedValue([]),
      newAccounts: jest.fn().mockResolvedValue([]),
      accounts: jest.fn().mockResolvedValue([]),
      breakdown: jest.fn().mockResolvedValue([]),
      signups: jest.fn().mockResolvedValue({ addresses: 0, networks: 0, attempts: 0, created: 0 }),
    };
    return { bursts, controller: new SecurityBurstsAdminController(bursts as never) };
  };
  const ago = (seconds: number): Date => new Date(now.getTime() - seconds * 1000);

  it('is behind the admin guard and the platform-operator guard, as a whole', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SecurityBurstsAdminController)).toEqual([
      AdminGuard,
      SuperadminGuard,
    ]);
  });

  it('with no query: the last hour, 20 rows, and each question its own minimum', async () => {
    const { controller, bursts } = setup();
    await controller.sources({});
    await controller.mailboxes({});
    await controller.newAccounts({});
    await controller.accounts({});
    await controller.breakdown({});
    const hour = { since: ago(3600), limit: 20 };
    expect(bursts.sources).toHaveBeenCalledWith('network', { ...hour, min: 1 });
    expect(bursts.mailboxes).toHaveBeenCalledWith({ ...hour, min: 2 });
    expect(bursts.newAccounts).toHaveBeenCalledWith({
      ...hour,
      min: 2,
      createdSince: ago(7 * 86_400),
    });
    expect(bursts.accounts).toHaveBeenCalledWith({ ...hour, min: 1 });
    expect(bursts.breakdown).toHaveBeenCalledWith({ since: ago(3600), limit: 200 });
    expect(bursts.signups).toHaveBeenCalledWith(ago(3600));
  });

  it('passes a window, a limit, a minimum, the kind of source and the age of a new account', async () => {
    const { controller, bursts } = setup();
    const reply = await controller.sources({ window: '10m', limit: '5', min: '30', by: 'address' });
    expect(bursts.sources).toHaveBeenCalledWith('address', { since: ago(600), limit: 5, min: 30 });
    expect(reply).toEqual({ since: ago(600), by: 'address', rows: [] });
    await controller.newAccounts({ window: '1d', age: '2d' });
    expect(bursts.newAccounts).toHaveBeenCalledWith({
      since: ago(86_400),
      limit: 20,
      min: 2,
      createdSince: ago(2 * 86_400),
    });
  });

  it.each([
    ['window', { window: 'a while' }],
    ['a window under a minute', { window: '5s' }],
    ['a window over seven days', { window: '8d' }],
    ['a limit over 100', { limit: '101' }],
    ['a limit of zero', { limit: '0' }],
    ['a limit that is not a number', { limit: '1e3' }],
    ['a negative minimum', { min: '-1' }],
  ])('refuses %s and asks nothing of the table', async (_name, query) => {
    const { controller, bursts } = setup();
    await expect(controller.accounts(query)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.breakdown(query)).rejects.toBeInstanceOf(BadRequestException);
    expect(bursts.accounts).not.toHaveBeenCalled();
    expect(bursts.breakdown).not.toHaveBeenCalled();
  });

  it('refuses a kind of source that is not one, and an age over thirty days', async () => {
    const { controller, bursts } = setup();
    await expect(controller.sources({ by: 'country' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.newAccounts({ age: '31d' })).rejects.toBeInstanceOf(BadRequestException);
    expect(bursts.sources).not.toHaveBeenCalled();
    expect(bursts.newAccounts).not.toHaveBeenCalled();
  });

  it('a repeated parameter (an array) or an object is ignored: the default applies', async () => {
    const { controller, bursts } = setup();
    await controller.mailboxes({ window: ['1m', '7d'], limit: { gt: '0' }, min: '' } as never);
    expect(bursts.mailboxes).toHaveBeenCalledWith({ since: ago(3600), limit: 20, min: 2 });
  });
});
