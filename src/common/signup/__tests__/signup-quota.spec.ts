import { HttpException, Logger } from '@nestjs/common';
import { fakeSettings } from '../../settings/settings.test-fixture';
import { problemDocument } from '../../problem/problem';
import { refusalMark } from '../../problem/refusal';
import { settingDef } from '../../settings/settings.registry';
import { captureSecurityEvents, type CapturedSecurityEvents } from '../../../security-events/security-events.test-fixture';
import { MailDomainResolver, type MailDns } from '../mail-domain-resolver.service';
import { registrableDomain } from '../registrable-domain';
import { SignupQuotaService } from '../signup-quota.service';

const HOUR = 60 * 60 * 1000;
const dnsError = (code: string): Error => Object.assign(new Error(code), { code });

/** The sliding windows of RedisService over Maps, on the clock the test moves. */
function fakeWindows() {
  const sets = new Map<string, Map<string, number>>();
  const trim = (key: string, at: { nowMs: number; windowMs: number }) => {
    const set = sets.get(key) ?? new Map<string, number>();
    for (const [member, seen] of set) if (seen <= at.nowMs - at.windowMs) set.delete(member);
    sets.set(key, set);
    return set;
  };
  return {
    sets,
    slidingAdd: async (key: string, member: string, at: { nowMs: number; windowMs: number }) =>
      trim(key, at).set(member, at.nowMs).size,
    slidingRemove: async (key: string, member: string) => void sets.get(key)?.delete(member),
  };
}

/** DNS as a table: a domain's MX hosts, `address` for A only, absent = no such name. */
function fakeDns(table: Record<string, string[] | 'address' | 'timeout' | 'null-mx'>): MailDns & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    mx: async (domain) => {
      asked.push(domain);
      const entry = table[domain];
      if (entry === undefined) throw dnsError('ENOTFOUND');
      if (entry === 'timeout') throw dnsError('ETIMEOUT');
      if (entry === 'address') throw dnsError('ENODATA');
      if (entry === 'null-mx') return [{ exchange: '', priority: 0 }];
      return entry.map((exchange, i) => ({ exchange, priority: 10 * (entry.length - i) }));
    },
    a: async (domain) => {
      if (table[domain] === 'address') return ['192.0.2.1'];
      throw dnsError('ENODATA');
    },
    aaaa: async () => {
      throw dnsError('ENODATA');
    },
  };
}

interface Built {
  quota: SignupQuotaService;
  windows: ReturnType<typeof fakeWindows>;
  dns: ReturnType<typeof fakeDns>;
  invited: Set<string>;
  members: Set<string>;
}

function build(
  env: Record<string, string | undefined> = {},
  table: Parameters<typeof fakeDns>[0] = {},
): Built {
  const windows = fakeWindows();
  const resolver = new MailDomainResolver();
  const dns = fakeDns(table);
  resolver.dns = dns;
  const invited = new Set<string>();
  const members = new Set<string>();
  const prisma = {
    orgInvite: { count: async ({ where }: { where: { email: string } }) => (invited.has(where.email) ? 1 : 0) },
    membership: { count: async ({ where }: { where: { userId: string } }) => (members.has(where.userId) ? 1 : 0) },
  };
  const quota = new SignupQuotaService(fakeSettings(env), windows as never, resolver, prisma as never);
  return { quota, windows, dns, invited, members };
}

const statusOf = async (work: Promise<unknown>): Promise<number> =>
  work.then(
    () => 200,
    (error: unknown) => (error instanceof HttpException ? error.getStatus() : 500),
  );

describe('the registrable part of a host name', () => {
  it.each([
    ['example.com', 'example.com'],
    ['MX1.Mail.Example.COM.', 'example.com'],
    ['a.b.example.co.uk', 'example.co.uk'],
    ['mail.example.com.au', 'example.com.au'],
    ['aspmx.l.google.com', 'google.com'],
    ['example.io', 'example.io'],
    ['localhost', 'localhost'],
  ])('%s → %s', (host, expected) => {
    expect(registrableDomain(host)).toBe(expected);
  });
});

describe('where the mail of a domain goes', () => {
  it('is the MX host of the lowest preference', async () => {
    const resolver = new MailDomainResolver();
    resolver.dns = {
      mx: async () => [
        { exchange: 'Backup.Example.NET', priority: 20 },
        { exchange: 'mx1.mailhost.example.', priority: 5 },
      ],
      a: async () => [],
      aaaa: async () => [],
    };
    const route = await resolver.route('corp.example');
    expect(route).toEqual({ kind: 'mx', host: 'mx1.mailhost.example' });
    expect(MailDomainResolver.hostKey(route)).toBe('mailhost.example');
  });

  it('tells no such name, no record, an address without MX, and a null MX apart', async () => {
    const resolver = new MailDomainResolver();
    resolver.dns = fakeDns({ 'only-a.example': 'address', 'null.example': 'null-mx' });
    expect(await resolver.route('nowhere.example')).toEqual({ kind: 'none' });
    expect(await resolver.route('only-a.example')).toEqual({ kind: 'address' });
    expect(await resolver.route('null.example')).toEqual({ kind: 'none' });
  });

  it('a resolver that does not answer is "unknown", never "none"', async () => {
    const resolver = new MailDomainResolver();
    resolver.dns = fakeDns({ 'slow.example': 'timeout' });
    expect(await resolver.route('slow.example')).toEqual({ kind: 'unknown' });
    resolver.dns = {
      mx: async () => {
        throw dnsError('ENODATA');
      },
      a: async () => {
        throw dnsError('ESERVFAIL');
      },
      aaaa: async () => {
        throw dnsError('ENODATA');
      },
    };
    expect(await resolver.route('half.example')).toEqual({ kind: 'unknown' });
  });

  it('asks once per domain while the answer is fresh, and again after', async () => {
    const resolver = new MailDomainResolver();
    const dns = fakeDns({ 'corp.example': ['mx.corp.example'] });
    resolver.dns = dns;
    await resolver.route('corp.example', 0);
    await resolver.route('CORP.example.', 1000);
    expect(dns.asked).toHaveLength(1);
    await resolver.route('corp.example', 11 * 60 * 1000);
    expect(dns.asked).toHaveLength(2);
  });
});

describe('a domain no mail can reach gets no sign-up', () => {
  let captured: CapturedSecurityEvents;
  beforeEach(() => {
    captured = captureSecurityEvents();
  });
  afterEach(() => captured.restore());

  it('refuses a domain with no MX and no address record, and records the door and the domain', async () => {
    const { quota } = build({}, {});
    expect(await quota.canReceiveMail('Some.Person@nowhere.example', 'password')).toBe(false);
    expect(captured.records).toHaveLength(1);
    expect(captured.records[0]).toMatchObject({
      event: 'signup.refused',
      door: 'password',
      reason: 'mail_domain_unreachable',
      details: { emailDomain: 'nowhere.example' },
    });
    expect(captured.lines.join('\n').toLowerCase()).not.toContain('some.person');
  });

  it('lets through a domain with an MX, one with only an address, and one the resolver was silent on', async () => {
    const { quota } = build(
      {},
      { 'corp.example': ['mx.corp.example'], 'only-a.example': 'address', 'slow.example': 'timeout' },
    );
    for (const domain of ['corp.example', 'only-a.example', 'slow.example']) {
      expect(await quota.canReceiveMail(`a@${domain}`, 'magic-link')).toBe(true);
    }
    expect(captured.records).toHaveLength(0);
  });

  it('makes no lookup with the setting off, or for a shared mailbox provider', async () => {
    const off = build({ SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED: 'false' });
    expect(await off.quota.canReceiveMail('a@nowhere.example', 'password')).toBe(true);
    expect(off.dns.asked).toHaveLength(0);
    const on = build();
    expect(await on.quota.canReceiveMail('a@gmail.com', 'password')).toBe(true);
    expect(on.dns.asked).toHaveLength(0);
  });
});

describe('new verified accounts are counted per mail domain and per mail host', () => {
  let captured: CapturedSecurityEvents;
  let now: jest.SpyInstance;
  let clock = 0;
  beforeEach(() => {
    captured = captureSecurityEvents();
    clock = 1_800_000_000_000;
    now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    now.mockRestore();
    jest.restoreAllMocks();
    captured.restore();
  });

  const prove = (b: Built, email: string, userId?: string) =>
    statusOf(b.quota.admitProof({ email, door: 'password', userId }));

  it('the defaults are five a day per domain and per mail host', () => {
    expect(settingDef('SIGNUP_VERIFIED_PER_DOMAIN_DAILY_LIMIT')?.default).toBe('5');
    expect(settingDef('SIGNUP_VERIFIED_PER_MX_DAILY_LIMIT')?.default).toBe('5');
    expect(settingDef('SIGNUP_PENDING_PER_DOMAIN_LIMIT')?.default).toBe('1');
  });

  it('six proofs in a day on one small domain: the sixth is answered 429, and passes after the window', async () => {
    const b = build({}, { 'corp.example': ['mx.corp.example'] });
    for (let i = 1; i <= 5; i++) {
      clock += HOUR;
      expect(await prove(b, `p${i}@corp.example`)).toBe(200);
    }
    clock += HOUR;
    expect(await prove(b, 'p6@corp.example')).toBe(429);
    // A subdomain of it is the same domain.
    expect(await prove(b, 'p7@mail.corp.example')).toBe(429);
    // Refused proofs took nothing: the five are still five.
    expect(b.windows.sets.get('signup:verified:dom:corp.example')?.size).toBe(5);

    const refusal = captured.records.find((r) => r.reason === 'verified_domain_limit');
    expect(refusal).toMatchObject({
      event: 'signup.refused',
      door: 'password',
      details: { emailDomain: 'corp.example', limit: 5 },
    });

    // 24 hours after the first proof it has left the window.
    clock += 19 * HOUR;
    expect(await prove(b, 'p6@corp.example')).toBe(200);
    expect(await prove(b, 'p8@corp.example')).toBe(429);
  });

  it('the answer over the limit names neither the limit nor the domain', async () => {
    const b = build({ SIGNUP_VERIFIED_PER_DOMAIN_DAILY_LIMIT: '1', SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED: 'false' });
    await b.quota.admitProof({ email: 'a@corp.example', door: 'email-code' });
    const error = await b.quota.admitProof({ email: 'b@corp.example', door: 'email-code' }).catch((e: unknown) => e);
    expect((error as HttpException).getResponse()).toEqual({
      statusCode: 429,
      error: 'try_later',
      message: 'This cannot be completed right now. Try again later.',
    });
  });

  it('the answer over the limit is the problem signup_limited, with the members it always had', async () => {
    const b = build({ SIGNUP_VERIFIED_PER_DOMAIN_DAILY_LIMIT: '1', SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED: 'false' });
    await b.quota.admitProof({ email: 'a@corp.example', door: 'email-code' });
    const error: unknown = await b.quota
      .admitProof({ email: 'b@corp.example', door: 'email-code' })
      .catch((e: unknown) => e);
    expect(refusalMark(error)).toEqual({ code: 'signup_limited', reason: 'signup_limited' });
    expect(problemDocument(error)).toMatchObject({
      status: 429,
      body: {
        code: 'signup_limited',
        statusCode: 429,
        error: 'try_later',
        message: 'This cannot be completed right now. Try again later.',
      },
    });
  });

  it('an address proven twice is counted once', async () => {
    const b = build({ SIGNUP_VERIFIED_PER_DOMAIN_DAILY_LIMIT: '2', SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED: 'false' });
    for (let i = 0; i < 4; i++) expect(await prove(b, 'Same@corp.example')).toBe(200);
    expect(await prove(b, 'other@corp.example')).toBe(200);
    expect(await prove(b, 'third@corp.example')).toBe(429);
  });

  it('six domains served by one mail host: the sixth proof is refused, and its domain count is given back', async () => {
    const table: Record<string, string[]> = {};
    for (let i = 1; i <= 6; i++) table[`d${i}.example`] = [`mx${i}.throwaway-host.example`];
    table['own.example'] = ['mail.own.example'];
    const b = build({}, table);
    for (let i = 1; i <= 5; i++) expect(await prove(b, `a@d${i}.example`)).toBe(200);
    expect(await prove(b, 'a@d6.example')).toBe(429);
    expect(b.windows.sets.get('signup:verified:dom:d6.example')?.size).toBe(0);
    expect(captured.records.find((r) => r.reason === 'verified_mx_limit')).toMatchObject({
      details: { emailDomain: 'd6.example', mxHost: 'throwaway-host.example', limit: 5 },
    });
    // A domain with a mail host of its own is not affected.
    expect(await prove(b, 'a@own.example')).toBe(200);
  });

  it('a shared mail host is not counted: any number of domains hosted there pass', async () => {
    const table: Record<string, string[]> = {};
    for (let i = 1; i <= 12; i++) table[`corp${i}.example`] = ['aspmx.l.google.com'];
    const b = build({}, table);
    for (let i = 1; i <= 12; i++) expect(await prove(b, `a@corp${i}.example`)).toBe(200);
    expect([...b.windows.sets.keys()].some((key) => key.startsWith('signup:verified:mx:'))).toBe(false);
  });

  it('a shared mailbox provider is not counted at all', async () => {
    const b = build();
    for (let i = 0; i < 40; i++) expect(await prove(b, `person${i}@gmail.com`)).toBe(200);
    expect(b.windows.sets.size).toBe(0);
    expect(b.dns.asked).toHaveLength(0);
  });

  it('an operator adds a shared provider at runtime', async () => {
    const env: Record<string, string | undefined> = { SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED: 'false' };
    const b = build(env);
    for (let i = 1; i <= 5; i++) await prove(b, `p${i}@campus.example`);
    expect(await prove(b, 'p6@campus.example')).toBe(429);
    env.SIGNUP_SHARED_MAIL_DOMAINS = 'gmail.com,campus.example';
    expect(await prove(b, 'p6@campus.example')).toBe(200);
  });

  it('a person an organisation invited, or one already its member, is not counted', async () => {
    const b = build({ SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED: 'false' });
    for (let i = 1; i <= 5; i++) await prove(b, `p${i}@corp.example`);
    expect(await prove(b, 'new@corp.example')).toBe(429);

    b.invited.add('invited@corp.example');
    expect(await prove(b, 'Invited@Corp.example')).toBe(200);
    b.members.add('user-1');
    expect(await prove(b, 'provisioned@corp.example', 'user-1')).toBe(200);
    // Neither took a place.
    expect(b.windows.sets.get('signup:verified:dom:corp.example')?.size).toBe(5);
  });

  it('0 turns a limit off', async () => {
    const b = build({ SIGNUP_VERIFIED_PER_DOMAIN_DAILY_LIMIT: '0', SIGNUP_VERIFIED_PER_MX_DAILY_LIMIT: '0' });
    for (let i = 0; i < 20; i++) expect(await prove(b, `p${i}@corp.example`)).toBe(200);
    expect(b.dns.asked).toHaveLength(0);
  });

  it('with the lookup off, or silent, only the domain is counted', async () => {
    const off = build({ SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED: 'false' });
    const silent = build({}, { 'd1.example': 'timeout', 'd2.example': 'timeout' });
    for (const b of [off, silent]) {
      for (let i = 1; i <= 8; i++) expect(await prove(b, `a@d${i}.example`)).toBe(200);
    }
    expect(off.dns.asked).toHaveLength(0);
  });

  it('nothing is proven while the counters are away', async () => {
    const b = build({ SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED: 'false' });
    b.windows.slidingAdd = async () => {
      throw new Error('redis is away');
    };
    expect(await prove(b, 'a@corp.example')).toBe(503);
  });
});
