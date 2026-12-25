import { SsfDeliveryService } from '../ssf-delivery.service';

/**
 * The push retry drain with two instances alive (a deploy swaps containers,
 * docs/DEPLOY.md): a failed delivery is sent by the instance that claims it,
 * not by both.
 */
describe('SsfDeliveryService.drainFailedPush', () => {
  const due = new Date('2026-12-24T00:00:00Z');
  const row = {
    id: 'd1',
    setJwt: 'set.jwt',
    status: 'failed',
    nextAttemptAt: due,
    stream: {
      deliveryMethod: 'push',
      pushEndpointUrl: 'https://rp.example/events',
      pushAuthHeader: null,
    },
  };

  function instance(store: { nextAttemptAt: Date }) {
    const deliver = jest.fn().mockResolvedValue(undefined);
    const prisma = {
      setDelivery: {
        // Both instances read the row before either claims it.
        findMany: jest.fn().mockResolvedValue([{ ...row }]),
        updateMany: jest.fn(
          async ({
            where,
            data,
          }: {
            where: { nextAttemptAt: Date };
            data: { nextAttemptAt: Date };
          }) => {
            if (store.nextAttemptAt.getTime() !== where.nextAttemptAt.getTime())
              return { count: 0 };
            store.nextAttemptAt = data.nextAttemptAt;
            return { count: 1 };
          },
        ),
      },
    };
    const service = new SsfDeliveryService(prisma as never, { deliver } as never);
    return { service, deliver, prisma };
  }

  it('sends a failed delivery once when two instances drain at the same time', async () => {
    const store = { nextAttemptAt: due };
    const a = instance(store);
    const b = instance(store);

    await Promise.all([a.service.drainFailedPush(), b.service.drainFailedPush()]);

    expect(a.deliver.mock.calls.length + b.deliver.mock.calls.length).toBe(1);
    expect(store.nextAttemptAt.getTime()).toBeGreaterThan(due.getTime());
  });

  it('claims by the value it read: status failed and the same nextAttemptAt', async () => {
    const a = instance({ nextAttemptAt: due });
    await a.service.drainFailedPush();
    expect(a.prisma.setDelivery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'd1', status: 'failed', nextAttemptAt: due } }),
    );
    expect(a.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryId: 'd1', url: 'https://rp.example/events' }),
    );
  });

  it('leaves a poll stream alone', async () => {
    const a = instance({ nextAttemptAt: due });
    a.prisma.setDelivery.findMany.mockResolvedValue([
      { ...row, stream: { deliveryMethod: 'poll', pushEndpointUrl: null } },
    ]);
    await a.service.drainFailedPush();
    expect(a.prisma.setDelivery.updateMany).not.toHaveBeenCalled();
    expect(a.deliver).not.toHaveBeenCalled();
  });
});
