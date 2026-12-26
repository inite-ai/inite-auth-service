import { Logger } from '@nestjs/common';
import { fakeSettings } from '../../settings/settings.test-fixture';
import { addressHash, canonicalAddress, recipientDomain } from '../mail-address';
import {
  MAIL_BUDGET_EXHAUSTED_EVENT,
  MAIL_RECIPIENT_LIMITED_EVENT,
  MailBudgetService,
  type MailDoor,
} from '../mail-budget.service';
import { emailLookup } from '../../email-identity.test-fixture';

/** The three Redis calls the budget makes, over a Map. Windows never expire here. */
function fakeRedis() {
  const store = new Map<string, number>();
  return {
    store,
    get: async (key: string) => (store.has(key) ? String(store.get(key)) : null),
    setIfAbsent: async (key: string) => (store.has(key) ? false : (store.set(key, 1), true)),
    incrWithTtl: async (key: string) => {
      store.set(key, (store.get(key) ?? 0) + 1);
      return store.get(key) as number;
    },
  };
}

function build(env: Record<string, string> = {}, verified: string[] = [], suppressed: string[] = []) {
  const redis = fakeRedis();
  const prisma = {
    $queryRaw: emailLookup(),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { email: string } }) =>
        verified.includes(where.email) ? { emailVerified: true } : null,
      ),
    },
  };
  const service = new MailBudgetService(prisma as never, redis as never, fakeSettings(env), {
    isSuppressed: async (address: string) => suppressed.includes(canonicalAddress(address)),
  } as never);
  const admit = async (to: string, door: MailDoor = 'magic-link') => !!(await service.admit({ to, door }));
  return { service, redis, admit };
}

/** No wait between mails and no per-mailbox count, to look at the ceilings alone. */
const CEILINGS_ONLY = { MAIL_PER_RECIPIENT_COOLDOWN_SECONDS: '0', MAIL_PER_RECIPIENT_DAILY_LIMIT: '0' };

describe('the counted form of an address', () => {
  it('folds case, space, +tags, and for Gmail dots and its second domain', () => {
    expect(canonicalAddress('  Some.One+shop@GoogleMail.com ')).toBe('someone@gmail.com');
    expect(canonicalAddress('Some.One+x@Example.org')).toBe('some.one@example.org');
    expect(addressHash('s.o.m.e.one@gmail.com')).toBe(addressHash('SomeOne+1@googlemail.com'));
    expect(addressHash('a@example.org')).not.toBe(addressHash('b@example.org'));
  });

  it('names the recipient domain, one name per provider', () => {
    expect(recipientDomain('A@GoogleMail.com')).toBe('gmail.com');
    expect(recipientDomain('a@Example.ORG')).toBe('example.org');
  });
});

describe('the budget for mail to unproven addresses', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('the defaults are 30 an hour, 200 a day, 10 an hour per domain, 60 s and 5 a day per mailbox', async () => {
    const { admit, redis } = build();
    for (let i = 0; i < 10; i++) expect(await admit(`p${i}@one.example`)).toBe(true);
    expect(await admit('p10@one.example')).toBe(false);
    for (let i = 0; i < 10; i++) expect(await admit(`p${i}@two.example`)).toBe(true);
    for (let i = 0; i < 10; i++) expect(await admit(`p${i}@three.example`)).toBe(true);
    // The hour's 30 are spent: another domain gets nothing either.
    expect(await admit('p0@four.example')).toBe(false);
    expect(redis.store.get('mail:unproven:h')).toBe(30);
  });

  it('counts every door together', async () => {
    const { admit } = build({ ...CEILINGS_ONLY, MAIL_UNPROVEN_HOURLY_LIMIT: '3' });
    expect(await admit('a@one.example', 'register')).toBe(true);
    expect(await admit('b@two.example', 'magic-link')).toBe(true);
    expect(await admit('c@three.example', 'email-code')).toBe(true);
    expect(await admit('d@four.example', 'email-change')).toBe(false);
    expect(await admit('e@five.example', 'password-reset')).toBe(false);
  });

  it('holds the daily ceiling when the hourly one is off', async () => {
    const { admit } = build({ ...CEILINGS_ONLY, MAIL_UNPROVEN_HOURLY_LIMIT: '0', MAIL_UNPROVEN_DAILY_LIMIT: '2' });
    expect(await admit('a@one.example')).toBe(true);
    expect(await admit('b@two.example')).toBe(true);
    expect(await admit('c@three.example')).toBe(false);
  });

  it('logs the stable event with the door and the recipient domain, never the address', async () => {
    const { admit } = build({ ...CEILINGS_ONLY, MAIL_UNPROVEN_HOURLY_LIMIT: '1' });
    await admit('first@one.example');
    await admit('Second.Person@Mailbox.Example', 'register');
    const line = warn.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith(MAIL_BUDGET_EXHAUSTED_EVENT));
    expect(line).toBe(
      `${MAIL_BUDGET_EXHAUSTED_EVENT} {"door":"register","domain":"mailbox.example","limit":"hourly"}`,
    );
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/second|person@/i);
  });

  it('does not count mail to an address a verified account has', async () => {
    const { admit, redis, service } = build({ ...CEILINGS_ONLY, MAIL_UNPROVEN_HOURLY_LIMIT: '1' }, ['owner@one.example']);
    for (let i = 0; i < 5; i++) {
      await expect(service.admit({ to: 'owner@one.example', door: 'magic-link' })).resolves.toMatchObject({
        proven: true,
      });
    }
    expect(redis.store.size).toBe(0);
    expect(await admit('stranger@one.example')).toBe(true);
  });

  it('a request a ceiling refuses uses up neither the mailbox allowance nor the counters', async () => {
    const { admit, redis } = build({ MAIL_UNPROVEN_HOURLY_LIMIT: '1' });
    await admit('a@one.example');
    const before = new Map(redis.store);
    expect(await admit('b@two.example')).toBe(false);
    expect(redis.store).toEqual(before);
  });

  it('a limit set to 0 is off, and a value that is not a number means the default', async () => {
    const off = build({
      ...CEILINGS_ONLY,
      MAIL_UNPROVEN_HOURLY_LIMIT: '0',
      MAIL_UNPROVEN_DAILY_LIMIT: '0',
      MAIL_UNPROVEN_PER_DOMAIN_HOURLY_LIMIT: '0',
    });
    for (let i = 0; i < 300; i++) expect(await off.admit(`p${i}@one.example`)).toBe(true);

    const junk = build({ ...CEILINGS_ONLY, MAIL_UNPROVEN_PER_DOMAIN_HOURLY_LIMIT: 'many' });
    for (let i = 0; i < 10; i++) await junk.admit(`p${i}@one.example`);
    expect(await junk.admit('p10@one.example')).toBe(false);
  });

  it('sends nothing when the counters cannot be reached', async () => {
    const { service, redis } = build();
    redis.get = async () => {
      throw new Error('redis down');
    };
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await expect(service.admit({ to: 'a@one.example', door: 'register' })).resolves.toBeNull();
    error.mockRestore();
  });
});

describe('one mailbox, whichever door and however it is spelled', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('waits between two mails, across doors and spellings', async () => {
    const { admit } = build();
    expect(await admit('some.one@gmail.com', 'register')).toBe(true);
    expect(await admit('someone@gmail.com', 'magic-link')).toBe(false);
    expect(await admit('SomeOne+a@googlemail.com', 'email-code')).toBe(false);
    expect(await admit('someone.else@gmail.com', 'email-code')).toBe(true);
    expect(String(warn.mock.calls[0][0])).toBe(
      `${MAIL_RECIPIENT_LIMITED_EVENT} {"door":"magic-link","domain":"gmail.com","limit":"cooldown"}`,
    );
  });

  it('gets at most the daily number, across doors', async () => {
    const { admit } = build({ MAIL_PER_RECIPIENT_COOLDOWN_SECONDS: '0', MAIL_PER_RECIPIENT_DAILY_LIMIT: '2' });
    expect(await admit('a+1@one.example', 'register')).toBe(true);
    expect(await admit('a+2@one.example', 'resend-verification')).toBe(true);
    expect(await admit('A@one.example', 'password-reset')).toBe(false);
    expect(await admit('b@one.example', 'password-reset')).toBe(true);
  });
});
