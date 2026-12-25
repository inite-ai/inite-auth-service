import { DisposableListService } from '../../src/common/signup/disposable-list.service';
import { isDisposableEmail } from '../../src/common/signup/disposable-email';
import {
  startSourceStub,
  type SourceStub,
} from '../../src/common/signup/disposable-list.test-fixture';
import { fakeSettings } from '../../src/common/settings/settings.test-fixture';
import { closeDb, db } from './support/db';
import { E2E_DISPOSABLE_SOURCE } from './support/env';
import { Visitor } from './support/http';
import { unique } from './support/flows';

let stub: SourceStub;
beforeAll(async () => {
  stub = await startSourceStub(`/${unique()}.conf`);
});
afterAll(async () => {
  await db().signupDomainList.deleteMany({ where: { sourceUrl: stub.url } });
  await stub.close();
  await closeDb();
});

/**
 * The list service of this test is its own instance over the suite's real
 * Postgres table, with a source on loopback: what a first fetch, a refused
 * one and a second instance do to the stored rows. The running app is a
 * different instance with its own memory; its source is kept in the setting
 * here so that its row is not taken for a removed source.
 */
describe('the fetched list of disposable-mail domains, in Postgres', () => {
  const lock = { setIfAbsent: async () => true, del: async () => undefined };
  const instance = (): DisposableListService => {
    const settings = fakeSettings({
      SIGNUP_DISPOSABLE_LIST_SOURCES: `${E2E_DISPOSABLE_SOURCE}\n${stub.url}`,
    });
    const service = new DisposableListService(db() as never, lock as never, settings);
    service.fetchImpl = stub.fetchImpl;
    return service;
  };
  const row = () => db().signupDomainList.findUnique({ where: { sourceUrl: stub.url } });

  it('the app started on the stored list without asking anybody, and refuses a sign-up on it', async () => {
    const stored = await db().signupDomainList.findUnique({
      where: { sourceUrl: E2E_DISPOSABLE_SOURCE },
    });
    expect(stored).toMatchObject({ lastError: null, attemptedAt: stored?.checkedAt });
    const res = await new Visitor().post('/v1/auth/password/register', {
      json: { email: `x-${unique()}@fexbox.org`, password: `E2e-${unique()}-Aa1` },
    });
    expect(res.status).toBe(400);
  });

  it('a source with no row is fetched at once; a second instance loads what the first stored', async () => {
    const domain = `first-${unique()}.example`;
    stub.answer = { body: `${domain}\nsecond.${domain}\n`, etag: '"a"' };
    await instance().tick();

    expect(await row()).toMatchObject({ domainCount: 2, etag: '"a"', lastError: null });
    expect(stub.requests).toHaveLength(1);
    // Only the source that was due was asked: the app's own was checked a moment ago.
    expect(isDisposableEmail(`a@${domain}`)).toBe(true);
    expect(isDisposableEmail('a@fexbox.org')).toBe(true);

    const other = instance();
    expect(await other.load()).toBeGreaterThanOrEqual(3);
    expect((await other.status()).sources.map((s) => s.source)).toEqual([
      E2E_DISPOSABLE_SOURCE,
      stub.url,
    ]);
    expect(stub.requests).toHaveLength(1);
  });

  it('an answer that is not a list leaves the stored list as it was, with the error beside it', async () => {
    const before = await row();
    stub.answer = { body: '<html>moved</html>' };
    await instance().refresh({ force: true });
    const after = await row();
    expect(after).toMatchObject({
      domains: before?.domains,
      hash: before?.hash,
      domainCount: 2,
      fetchedAt: before?.fetchedAt,
      lastError: 'not_a_list',
    });
    expect(
      await db().signupDomainList.count({
        where: { sourceUrl: E2E_DISPOSABLE_SOURCE, domainCount: { gt: 0 } },
      }),
    ).toBe(1);
  });
});
