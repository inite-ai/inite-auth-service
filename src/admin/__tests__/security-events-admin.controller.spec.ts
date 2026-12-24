import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AdminGuard } from '../../auth/guards/admin.guard';
import { SuperadminGuard } from '../../auth/guards/superadmin.guard';
import { SecurityEventsAdminController } from '../security-events-admin.controller';

/**
 * The read of recent security events. That a stranger cannot reach it is
 * proved over HTTP with every other admin route (a-stranger-cannot.spec.ts);
 * here: it is for platform operators, and what the query may say.
 */
describe('GET /v1/admin/security-events', () => {
  const setup = () => {
    const list = jest.fn().mockResolvedValue({ rows: [], pagination: {} });
    return { list, controller: new SecurityEventsAdminController({ list } as never) };
  };

  it('is behind the admin guard and the platform-operator guard, as a whole', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SecurityEventsAdminController)).toEqual([
      AdminGuard,
      SuperadminGuard,
    ]);
  });

  it('passes the filters: event, door, client, account, outcome, time, page', async () => {
    const { controller, list } = setup();
    await controller.list({
      event: 'signin.refused',
      door: ' password ',
      clientId: 'shop',
      userId: 'u1',
      outcome: 'refused',
      since: '2026-12-01T00:00:00Z',
      until: '2026-12-24',
      page: '2',
      limit: '25',
    });
    expect(list).toHaveBeenCalledWith({
      event: 'signin.refused',
      door: 'password',
      clientId: 'shop',
      userId: 'u1',
      outcome: 'refused',
      since: new Date('2026-12-01T00:00:00Z'),
      until: new Date('2026-12-24T00:00:00Z'),
      page: 2,
      limit: 25,
    });
  });

  it('no filter is no filter: nothing absent turns into a value', async () => {
    const { controller, list } = setup();
    await controller.list({});
    expect(Object.values(list.mock.calls[0][0]).every((v) => v === undefined)).toBe(true);
  });

  it('a repeated parameter (an array) or an empty one is ignored, never passed to the query', async () => {
    const { controller, list } = setup();
    await controller.list({
      userId: ['u1', 'u2'],
      clientId: { not: '' },
      door: '',
      page: 'x',
    } as never);
    expect(Object.values(list.mock.calls[0][0]).every((v) => v === undefined)).toBe(true);
  });

  it('refuses an outcome that is not one, and a date that is not one', async () => {
    const { controller, list } = setup();
    await expect(controller.list({ outcome: 'maybe' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.list({ since: 'yesterday-ish' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(list).not.toHaveBeenCalled();
  });
});
