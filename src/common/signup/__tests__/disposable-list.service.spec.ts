import { Logger } from '@nestjs/common';
import { fakeSettings } from '../../settings/settings.test-fixture';
import { settingDef } from '../../settings/settings.registry';
import { isDisposableEmail, setFetchedDisposableDomains } from '../disposable-email';
import {
  parseDomainList,
  parseSources,
  SOURCE_MAX_BYTES,
  fetchDomainList,
} from '../disposable-list-source';
import {
  DISPOSABLE_LIST_REFRESH_FAILED_EVENT,
  DISPOSABLE_LIST_REFRESHED_EVENT,
  DisposableListService,
} from '../disposable-list.service';
import {
  fakeListTable,
  fakeLock,
  startSourceStub,
  type SourceStub,
} from '../disposable-list.test-fixture';
import { fakeSignupPolicy } from '../signup-policy.test-fixture';
import { SIGNUP_REFUSED_MESSAGE } from '../signup-policy.service';

const HOUR = 60 * 60 * 1000;
/** A list of `n` domains, the first always `throwaway.example`. */
const listOf = (n: number): string =>
  ['throwaway.example', ...Array.from({ length: n - 1 }, (_, i) => `d${i}.throwaway.example`)].join(
    '\n',
  ) + '\n';

describe('the list of disposable e-mail domains is fetched and kept by the service', () => {
  let stub: SourceStub;
  beforeEach(async () => {
    stub = await startSourceStub();
    setFetchedDisposableDomains(new Set());
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    setFetchedDisposableDomains(new Set());
    await stub.close();
  });

  function build(
    env: Record<string, string | undefined> = {},
    table = fakeListTable(),
    lock = fakeLock(),
  ) {
    const settings = { SIGNUP_DISPOSABLE_LIST_SOURCES: stub.url, ...env };
    const audited: Array<{ event: string; success: boolean; metadata?: Record<string, unknown> }> =
      [];
    const audit = { record: async (e: (typeof audited)[number]) => void audited.push(e) };
    const service = new DisposableListService(
      table as never,
      lock as never,
      fakeSettings(settings),
      audit as never,
    );
    service.fetchImpl = stub.fetchImpl;
    return { service, table, lock, audited, settings };
  }

  it('nothing is in the repository: with no list fetched only the short list in the code and the operator additions refuse', () => {
    expect(isDisposableEmail('a@throwaway.example')).toBe(false);
    expect(isDisposableEmail('a@mailinator.com')).toBe(true);
    // mail.cx is an operator addition by default, not a line in the code.
    expect(settingDef('SIGNUP_BLOCKED_EMAIL_DOMAINS')?.default).toBe('mail.cx');
    expect(isDisposableEmail('a@mail.cx')).toBe(false);
    expect(fakeSignupPolicy().isRefusedEmail('a@mail.cx', 'password')).toBe(true);
    expect(
      fakeSignupPolicy({ SIGNUP_BLOCKED_EMAIL_DOMAINS: 'other.example' }).isRefusedEmail(
        'a@mail.cx',
        'password',
      ),
    ).toBe(false);
  });

  it('the default source is the disposable-email-domains blocklist over https, asked once a day', () => {
    expect(settingDef('SIGNUP_DISPOSABLE_LIST_SOURCES')?.default).toBe(
      'https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf',
    );
    expect(settingDef('SIGNUP_DISPOSABLE_LIST_REFRESH_HOURS')?.default).toBe('24');
    expect(settingDef('SIGNUP_DISPOSABLE_LIST_ENABLED')?.default).toBe('true');
  });

  it('a first start with an empty table fetches at once, and sign-up refusals follow the list', async () => {
    stub.answer = { body: listOf(50), etag: '"v1"' };
    const { service, table, audited } = build();
    const policy = fakeSignupPolicy();
    expect((await service.status()).waitingForFirstList).toBe(true);
    expect(policy.isRefusedEmail('a@throwaway.example', 'password')).toBe(false);

    await service.tick();

    expect(table.rows.get(stub.url)).toMatchObject({
      domainCount: 50,
      etag: '"v1"',
      lastError: null,
    });
    expect(policy.isRefusedEmail('a@throwaway.example', 'password')).toBe(true);
    expect(policy.isRefusedEmail('a@mx.d7.throwaway.example', 'magic-link')).toBe(true);
    expect(() => policy.assertEmailAllowed('a@throwaway.example', 'email-change')).toThrow(
      SIGNUP_REFUSED_MESSAGE,
    );
    expect(policy.isRefusedEmail('a@example.org', 'password')).toBe(false);
    expect(await service.status()).toMatchObject({
      enabled: true,
      domainsInMemory: 50,
      waitingForFirstList: false,
      sources: [{ source: stub.url, domainCount: 50, lastError: null }],
    });
    expect(audited).toEqual([
      expect.objectContaining({ event: DISPOSABLE_LIST_REFRESHED_EVENT, success: true }),
    ]);
  });

  it('the request carries a generic User-Agent and no credentials, cookie or anything about a user', async () => {
    stub.answer = { body: listOf(5) };
    await build().service.tick();
    const { headers } = stub.requests[0]!;
    expect(headers['user-agent']).toBe('disposable-list-refresh');
    expect(headers.authorization).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(Object.keys(headers).sort()).toEqual(
      expect.arrayContaining(['accept', 'host', 'user-agent']),
    );
  });

  it('is asked again only when due, sends the ETag back, and a 304 keeps the list', async () => {
    stub.answer = { body: listOf(50), etag: '"v1"' };
    const { service, table } = build();
    const t0 = new Date('2026-01-01T00:00:00Z');
    await service.tick(t0);
    await service.tick(new Date(t0.getTime() + 23 * HOUR));
    expect(stub.requests).toHaveLength(1);

    const fetchedAt = table.rows.get(stub.url)?.fetchedAt;
    const later = new Date(t0.getTime() + 25 * HOUR);
    await service.tick(later);
    expect(stub.requests).toHaveLength(2);
    expect(stub.requests[1]?.headers['if-none-match']).toBe('"v1"');
    expect(table.rows.get(stub.url)).toMatchObject({
      domainCount: 50,
      fetchedAt,
      checkedAt: later,
      lastError: null,
    });
    expect(isDisposableEmail('a@throwaway.example')).toBe(true);
  });

  it('a list more than a fifth shorter is refused: the one held stays, and the failure is recorded', async () => {
    stub.answer = { body: listOf(100) };
    const { service, table, audited } = build();
    const t0 = new Date('2026-01-01T00:00:00Z');
    await service.tick(t0);
    stub.answer = { body: listOf(79) };
    await service.tick(new Date(t0.getTime() + 25 * HOUR));

    expect(table.rows.get(stub.url)).toMatchObject({ domainCount: 100, lastError: 'shrunk' });
    expect(isDisposableEmail('a@d98.throwaway.example')).toBe(true);
    expect(audited[audited.length - 1]).toMatchObject({
      event: DISPOSABLE_LIST_REFRESH_FAILED_EVENT,
      success: false,
      metadata: { source: 'lists.stub.test/disposable.conf', error: 'shrunk' },
    });
    // A list a little shorter is a list.
    stub.answer = { body: listOf(81) };
    await service.refresh({ force: true });
    expect(table.rows.get(stub.url)).toMatchObject({ domainCount: 81, lastError: null });
  });

  it.each<[string, SourceStub['answer'], string]>([
    ['a page that is not a list', { body: '<html><body>Not Found</body></html>' }, 'not_a_list'],
    [
      'a list with one line that is not a domain',
      { body: 'good.example\nnot a domain\n' },
      'not_a_list',
    ],
    ['an empty answer', { body: '\n# nothing\n' }, 'empty'],
    ['an error status', { status: 503, body: 'later' }, 'http_503'],
    [
      'an answer over the size cap',
      { body: `${'a'.repeat(60)}.example\n`.repeat(SOURCE_MAX_BYTES / 60) },
      'too_large',
    ],
  ])('%s never replaces a good list', async (_name, answer, code) => {
    stub.answer = { body: listOf(40) };
    const { service, table, audited } = build();
    await service.tick();
    stub.answer = answer;
    await service.refresh({ force: true });

    expect(table.rows.get(stub.url)).toMatchObject({ domainCount: 40, lastError: code });
    expect(String(table.rows.get(stub.url)?.domains).split('\n')).toHaveLength(40);
    expect(isDisposableEmail('a@throwaway.example')).toBe(true);
    expect(audited[audited.length - 1]).toMatchObject({
      event: DISPOSABLE_LIST_REFRESH_FAILED_EVENT,
      metadata: { error: code },
    });
  });

  it('a source that does not answer in time is a failure, not a wait', async () => {
    stub.answer = { hang: true };
    const answer = await fetchDomainList(stub.url, { fetchImpl: stub.fetchImpl, timeoutMs: 150 });
    expect(answer).toEqual({ kind: 'error', code: 'timeout' });
  });

  it('a first fetch that fails leaves no list, says so, and is tried again within the hour, not every tick', async () => {
    stub.answer = { status: 500 };
    const { service, table } = build();
    const t0 = new Date('2026-01-01T00:00:00Z');
    await service.tick(t0);
    expect(table.rows.get(stub.url)).toMatchObject({ domainCount: 0, lastError: 'http_500' });
    expect(await service.status()).toMatchObject({ waitingForFirstList: true, domainsInMemory: 0 });

    await service.tick(new Date(t0.getTime() + 10 * 60 * 1000));
    expect(stub.requests).toHaveLength(1);
    stub.answer = { body: listOf(10) };
    await service.tick(new Date(t0.getTime() + HOUR));
    expect(stub.requests).toHaveLength(2);
    expect(await service.status()).toMatchObject({
      waitingForFirstList: false,
      domainsInMemory: 10,
    });
  });

  it('one instance refreshes at a time; the other takes over the stored list by its hash', async () => {
    stub.answer = { body: listOf(30) };
    const table = fakeListTable();
    const lock = fakeLock();
    const first = build({}, table, lock);
    const second = build({}, table, lock);

    // Another instance holds the lock: this one asks nobody.
    lock.keys.add('signup:disposable-list:refresh');
    expect(await second.service.refresh({ force: true })).toBe(false);
    expect(stub.requests).toHaveLength(0);
    lock.keys.clear();

    expect(await first.service.refresh({ force: true })).toBe(true);
    expect(lock.keys.size).toBe(0);
    expect(stub.requests).toHaveLength(1);

    // The second instance's memory is its own: emptied here, then synced from the table.
    setFetchedDisposableDomains(new Set());
    await second.service.sync();
    expect(isDisposableEmail('a@throwaway.example')).toBe(true);
    expect(stub.requests).toHaveLength(1);
  });

  it('with the list switched off nothing is fetched', async () => {
    stub.answer = { body: listOf(10) };
    const { service } = build({ SIGNUP_DISPOSABLE_LIST_ENABLED: 'false' });
    await service.tick();
    expect(stub.requests).toHaveLength(0);
  });

  it('only https sources are asked; a source taken out of the setting is forgotten', async () => {
    expect(
      parseSources(
        ` https://a.example/list.txt,\nhttp://b.example/list.txt\nfile:///etc/passwd , https://user:pw@c.example/x `,
      ),
    ).toEqual({
      urls: ['https://a.example/list.txt'],
      refused: ['http://b.example/list.txt', 'file:///etc/passwd', 'https://user:pw@c.example/x'],
    });
    expect(await fetchDomainList('http://127.0.0.1:1/x', { fetchImpl: stub.fetchImpl })).toEqual({
      kind: 'error',
      code: 'not_https',
    });
    // With nothing replaced: a source that is not on a public address is not asked.
    expect(await fetchDomainList('https://127.0.0.1/list.txt')).toEqual({
      kind: 'error',
      code: 'refused_address',
    });
    expect(await fetchDomainList('https://lists.stub.test:8443/list.txt')).toEqual({
      kind: 'error',
      code: 'refused_port',
    });

    stub.answer = { body: listOf(10) };
    const { service, table, settings } = build();
    await service.tick();
    expect(table.rows.size).toBe(1);
    settings.SIGNUP_DISPOSABLE_LIST_SOURCES = 'https://lists.stub.test/other.conf';
    stub.answer = { body: 'other.example\n' };
    await service.refresh({ force: true });
    expect([...table.rows.keys()]).toEqual(['https://lists.stub.test/other.conf']);
    expect(isDisposableEmail('a@throwaway.example')).toBe(false);
    expect(isDisposableEmail('a@other.example')).toBe(true);
    expect((await service.status()).refusedSources).toEqual([]);
  });

  it('reads one domain per line, with comments and blank lines, and nothing else', () => {
    expect(parseDomainList('# header\n\nB.example\na.example\r\nb.example\n')).toEqual([
      'a.example',
      'b.example',
    ]);
    expect(parseDomainList('a.example\nhttps://b.example\n')).toBeNull();
    expect(parseDomainList('a.example b.example\n')).toBeNull();
  });
});
