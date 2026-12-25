import { SignupListAdminController } from '../signup-list-admin.controller';
import type { DisposableListStatus } from '../../common/signup/disposable-list.service';

const status: DisposableListStatus = {
  enabled: true,
  domainsInMemory: 3,
  waitingForFirstList: false,
  refreshHours: 24,
  refusedSources: [],
  sources: [
    {
      source: 'https://lists.stub.test/disposable.conf',
      domainCount: 3,
      fetchedAt: '2026-01-01T00:00:00.000Z',
      checkedAt: '2026-01-02T00:00:00.000Z',
      lastError: null,
      lastErrorAt: null,
    },
  ],
};

function build(refreshed: boolean) {
  const list = { status: jest.fn(async () => status), refresh: jest.fn(async () => refreshed) };
  const audit = { record: jest.fn(async () => undefined) };
  return {
    list,
    audit,
    controller: new SignupListAdminController(list as never, audit as never),
  };
}

describe('the admin view of the disposable-mail list', () => {
  it('reports what the service holds', async () => {
    const { controller } = build(true);
    expect(await controller.status()).toEqual(status);
  });

  it('"Refresh now" asks every source whatever is due, is audited under the operator, and answers with the status', async () => {
    const { controller, list, audit } = build(true);
    const res = await controller.refresh({ did: 'did:example:operator' } as never);
    expect(list.refresh).toHaveBeenCalledWith({ force: true });
    expect(res).toEqual({ ...status, refreshed: true });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'admin.signup.disposable_list.refresh',
        sub: 'did:example:operator',
        metadata: { refreshed: true },
      }),
    );
  });

  it('says so when another instance was already refreshing', async () => {
    const { controller } = build(false);
    expect((await controller.refresh({ userId: 'u1' } as never)).refreshed).toBe(false);
  });
});
