import { EmailCodeLimitsService } from '../email-code-limits.service';
import { IdentityEmailService } from '../identity-email.service';
import { mailedTokenHash } from '../pending-email-change';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { settingDef } from '../../common/settings/settings.registry';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../../security-events/security-events.test-fixture';
import { emailLookup } from '../../common/email-identity.test-fixture';

type Row = Record<string, unknown> & { id: string };
const yieldOnce = () => new Promise<void>((r) => setImmediate(r));

/** One account in a store whose every call yields first, so calls made together interleave. */
function build(settings: Record<string, string | undefined> = {}, account: Partial<Row> = {}) {
  const row: Row = {
    id: 'u',
    email: 'old@example.com',
    emailVerified: true,
    passwordHash: null,
    emailVerificationToken: null,
    pendingEmail: null,
    pendingEmailTokenHash: null,
    pendingEmailExpires: null,
    ...account,
  };
  const matches = (where: Record<string, unknown>): boolean => {
    if (where.id !== undefined && where.id !== row.id) return false;
    for (const key of ['emailVerificationToken', 'pendingEmailTokenHash']) {
      if (typeof where[key] === 'string' && where[key] !== row[key]) return false;
    }
    if (Array.isArray(where.OR)) return !!row.emailVerificationToken || !!row.pendingEmailTokenHash;
    return true;
  };
  const prisma = {
    $queryRaw: emailLookup(),
    user: {
      findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        await yieldOnce();
        if (where.email) return null;
        return matches(where) ? { ...row } : null;
      }),
      findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        await yieldOnce();
        return matches(where) ? { ...row } : null;
      }),
      count: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        await yieldOnce();
        return matches(where) ? 1 : 0;
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        await yieldOnce();
        return Object.assign(row, data);
      }),
      // The check and the write are one step, as one UPDATE is.
      updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        await yieldOnce();
        if (!matches(where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
  };
  const counters = new Map<string, number>();
  const redis = {
    incrWithTtl: jest.fn(async (key: string) => {
      await yieldOnce();
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return next;
    }),
    del: jest.fn(async (key: string) => void counters.delete(key)),
  };
  const mails: string[] = [];
  const email = {
    sendEmailChangeVerification: jest.fn(async (_admission: unknown, link: string) => !!mails.push(link)),
    sendEmailChangeNotice: jest.fn(async () => true),
    sendEmailVerification: jest.fn(async (_admission: unknown, link: string) => !!mails.push(link)),
    sendWelcome: jest.fn(async () => true),
  };
  const limits = new EmailCodeLimitsService(prisma as never, redis as never, fakeSettings(settings));
  const service = new IdentityEmailService(
    prisma as never,
    email as never,
    { get: () => 'https://auth.example' } as never,
    { getIdentityById: async () => row } as never,
    {
      endSessions: jest.fn(async () => ({ refreshTokensRevoked: 0 })),
      // As AccountStateService.proveEmail: one UPDATE conditional on "not verified yet".
      proveEmail: jest.fn(async () => {
        await yieldOnce();
        if (row.emailVerified) return false;
        Object.assign(row, { emailVerified: true, emailVerificationToken: null, passwordHash: null });
        return true;
      }),
    } as never,
    fakeSignupPolicy(settings),
    openMailBudget(),
    limits,
  );
  const lastToken = () => new URL(mails[mails.length - 1] as string).searchParams.get('token') as string;
  return { service, row, mails, email, lastToken, counters };
}

describe('mailed e-mail verification codes are limited per account', () => {
  let events: CapturedSecurityEvents;
  beforeEach(() => {
    events = captureSecurityEvents();
  });
  afterEach(() => events.restore());
  const named = (name: string) => events.records.filter((r) => r.event === name);

  it('both limits are runtime settings with the stated defaults', () => {
    expect(settingDef('EMAIL_CODE_MAX_ATTEMPTS')?.default).toBe('5');
    expect(settingDef('EMAIL_CHANGE_DAILY_LIMIT')?.default).toBe('3');
  });

  it.each([
    ['an e-mail change', {}, 'change'],
    ['a sign-up verification', { emailVerified: false }, 'signup'],
  ])('%s: the fifth wrong code burns what is pending, and the right code then fails', async (_n, account, kind) => {
    const { service, row, lastToken } = build({}, account);
    if (kind === 'change') await service.requestEmailChange('u', 'new@example.com', '');
    else await service.resendEmailVerification('u');
    const right = lastToken();

    for (let i = 1; i <= 4; i++) {
      await expect(service.verifyEmail(`wrong-${i}`, { sessionUserId: 'u' })).rejects.toThrow('Invalid verification token');
    }
    expect(row.pendingEmailTokenHash ?? row.emailVerificationToken).toBe(mailedTokenHash(right));
    await expect(service.verifyEmail('wrong-5', { sessionUserId: 'u' })).rejects.toThrow('Invalid verification token');

    expect(row).toMatchObject({ emailVerificationToken: null, pendingEmailTokenHash: null, pendingEmail: null });
    await expect(service.verifyEmail(right, { sessionUserId: 'u' })).rejects.toThrow('Invalid verification token');
    expect(row.email).toBe('old@example.com');
    expect(named('email.verification_failed').slice(0, 5).map((r) => r.details?.attempts)).toEqual([1, 2, 3, 4, 5]);
    expect(named('email.code_burned')).toHaveLength(1);
    expect(named('email.code_burned')[0]).toMatchObject({ subjectUserId: 'u', outcome: 'refused' });
    expect(named('email.verified')).toHaveLength(0);
  });

  it('wrong codes arriving together are counted one by one and burn the code once', async () => {
    const { service, row, lastToken } = build();
    await service.requestEmailChange('u', 'new@example.com', '');
    const right = lastToken();

    const answers = await Promise.allSettled(
      Array.from({ length: 20 }, (_v, i) => service.verifyEmail(i % 2 ? 'same-wrong' : `wrong-${i}`, { sessionUserId: 'u' })),
    );
    expect(answers.every((a) => a.status === 'rejected')).toBe(true);
    expect(row.pendingEmailTokenHash).toBeNull();
    expect(named('email.code_burned')).toHaveLength(1);
    const counted = named('email.verification_failed').map((r) => r.details?.attempts).filter(Boolean);
    expect(new Set(counted).size).toBe(counted.length);
    await expect(service.verifyEmail(right, { sessionUserId: 'u' })).rejects.toThrow('Invalid verification token');
  });

  it('the right code arriving many times at once completes one change', async () => {
    const { service, row, lastToken } = build();
    await service.requestEmailChange('u', 'new@example.com', '');
    const right = lastToken();
    const answers = await Promise.allSettled(Array.from({ length: 10 }, () => service.verifyEmail(right, { sessionUserId: 'u' })));
    expect(answers.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    expect(row).toMatchObject({ email: 'new@example.com', emailVerified: true });
    expect(named('email.verified')).toHaveLength(1);
    expect(named('email.verified')[0]).toMatchObject({ subjectUserId: 'u', details: { kind: 'change' } });
  });

  it.each([
    ['in the browser of the sign-up', { ownSignupUserId: 'u' }],
    ['in any other browser', {}],
  ])('a sign-up verification used many times at once verifies once (%s)', async (_label, by) => {
    const { service, row, lastToken } = build({}, { emailVerified: false });
    await service.resendEmailVerification('u');
    const right = lastToken();
    const answers = await Promise.allSettled(Array.from({ length: 10 }, () => service.verifyEmail(right, by)));
    expect(answers.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    expect(row.emailVerified).toBe(true);
    expect(named('email.verified')).toMatchObject([{ details: { kind: 'signup' } }]);
  });

  it('a new code starts a clean count, and the limit follows the setting', async () => {
    const { service, row, lastToken } = build({ EMAIL_CODE_MAX_ATTEMPTS: '2', EMAIL_CHANGE_DAILY_LIMIT: '0' });
    await service.requestEmailChange('u', 'new@example.com', '');
    await expect(service.verifyEmail('wrong', { sessionUserId: 'u' })).rejects.toThrow();
    await service.requestEmailChange('u', 'new@example.com', '');
    await expect(service.verifyEmail('wrong', { sessionUserId: 'u' })).rejects.toThrow();
    expect(row.pendingEmailTokenHash).toBe(mailedTokenHash(lastToken()));
    await expect(service.verifyEmail('wrong', { sessionUserId: 'u' })).rejects.toThrow();
    expect(row.pendingEmailTokenHash).toBeNull();
  });

  it('a wrong code from nobody in particular is recorded and counted against no account', async () => {
    const { service, row, lastToken, counters } = build();
    await service.requestEmailChange('u', 'new@example.com', '');
    for (let i = 0; i < 8; i++) await expect(service.verifyEmail(`wrong-${i}`)).rejects.toThrow();
    expect(counters.has('email-code:wrong:u')).toBe(false);
    expect(row.pendingEmailTokenHash).toBe(mailedTokenHash(lastToken()));
    expect(named('email.verification_failed')).toHaveLength(8);
    expect(named('email.verification_failed')[0]).toMatchObject({ subjectUserId: null, reason: 'unknown_code' });
  });

  it('an account asks for three e-mail changes a day; each replaces the one before', async () => {
    const { service, row, mails, lastToken } = build();
    await service.requestEmailChange('u', 'one@example.com', '');
    const first = lastToken();
    await service.requestEmailChange('u', 'two@example.com', '');
    await service.requestEmailChange('u', 'three@example.com', '');
    expect(row.pendingEmail).toBe('three@example.com');
    await expect(service.verifyEmail(first)).rejects.toThrow('Invalid verification token');
    expect(row.email).toBe('old@example.com');

    await expect(service.requestEmailChange('u', 'four@example.com', '')).rejects.toMatchObject({ status: 429 });
    expect(mails).toHaveLength(3);
    expect(row.pendingEmail).toBe('three@example.com');
    expect(named('email.change_requested')).toHaveLength(3);
    expect(named('rate_limit.hit')[0]).toMatchObject({ subjectUserId: 'u', details: { bucket: 'email-change:daily' } });
  });

  it('a disposable address is refused before it is counted, written or mailed', async () => {
    const { service, row, mails, counters } = build();
    await expect(service.requestEmailChange('u', 'me@mailinator.com', '')).rejects.toMatchObject({ status: 400 });
    expect(mails).toHaveLength(0);
    expect(row.pendingEmail).toBeNull();
    expect(counters.size).toBe(0);
    expect(named('email.change_requested')).toHaveLength(0);
  });

  it('no event carries an address or a token', async () => {
    const { service, lastToken } = build();
    await service.requestEmailChange('u', 'new@example.com', '');
    await expect(service.verifyEmail('wrong', { sessionUserId: 'u' })).rejects.toThrow();
    await service.verifyEmail(lastToken(), { sessionUserId: 'u' });
    const text = events.lines.join('\n');
    expect(text).not.toContain('example.com');
    expect(text).not.toContain(lastToken());
  });
});
