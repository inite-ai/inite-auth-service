import { Logger } from '@nestjs/common';
import { AuthController, SIGNUP_ANSWER } from '../auth.controller';
import { AuthService } from '../auth.service';
import { MailPreferenceService, MAIL_NOT_ME_EVENT } from '../mail-preference.service';
import { MailPreferenceController } from '../mail-preference.controller';
import { IdentityEmailService } from '../../identity/identity-email.service';
import { IdentityController } from '../../identity/identity.controller';
import { mailedTokenHash } from '../../identity/pending-email-change';
import { UnverifiedAccountsService, UNVERIFIED_PRUNE_EVENT } from '../../account/unverified-accounts.service';
import { MailBudgetService, MAIL_SUPPRESSED_EVENT } from '../../common/mail-budget/mail-budget.service';
import { MailSuppressionService } from '../../common/mail-budget/mail-suppression.service';
import { NotMeLinkService } from '../../common/mail-budget/not-me-link.service';
import { addressHash } from '../../common/mail-budget/mail-address';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { EmailService } from '../../email/email.service';
import { EmailTransport, TRANSACTIONAL_HEADERS } from '../../email/email-transport.service';
import { htmlToText } from '../../email/mail-text';
import { emailLookup } from '../../common/email-identity.test-fixture';
import { mailLanguage } from '../../email/mail-language.test-fixture';

let log: jest.SpyInstance;
let warn: jest.SpyInstance;
beforeEach(() => {
  log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const VERIFIED = { id: 'v1', email: 'a@mailbox.example', emailVerified: true };
const WAITING = { id: 'w1', email: 'a@mailbox.example', emailVerified: false };

function authService(existing: unknown) {
  const prisma = { $queryRaw: emailLookup(), user: { findUnique: jest.fn(async () => existing), update: jest.fn(async () => ({})) } };
  const identity = { createIdentity: jest.fn(async () => ({ id: 'n1', email: 'a@mailbox.example' })) };
  const email = { sendAlreadyRegistered: jest.fn(async () => true) };
  const service = new AuthService(
    prisma as never,
    identity as never,
    {} as never,
    email as never,
    { sign: () => 'jwt' } as never,
    { get: () => 'x' } as never,
    { assertNotBreached: jest.fn() } as never,
    {} as never,
    {} as never,
    fakeSignupPolicy(),
    undefined,
    undefined,
    openMailBudget(),
  );
  return { service, prisma, identity, email };
}

/**
 * A sign-up says nothing about the address. Before, a taken address was
 * answered 400 "already exists" and a new one got a token and a session.
 */
describe('a password sign-up answers the same for every address', () => {
  const session = () => ({ id: 'sid', save: (done: (e?: unknown) => void) => done() }) as Record<string, unknown>;
  const request = (json = true) => ({ session: session(), is: () => json }) as never;
  const response = () => ({ cookie: jest.fn() });

  it.each([
    ['a new address', null, { userId: 'n1', own: true, verifiedOwner: false }],
    ['an address waiting to be verified', WAITING, { userId: 'w1', own: false, verifiedOwner: false }],
    ['an address with a verified account', VERIFIED, { userId: null, own: false, verifiedOwner: true }],
    ['a disabled account', { ...WAITING, disabledAt: new Date() }, { userId: null, own: false, verifiedOwner: false }],
  ])('%s', async (_label, existing, expected) => {
    const { service, prisma, identity } = authService(existing);
    await expect(service.registerWithPassword('a@mailbox.example', 'a-long-passphrase', 'N')).resolves.toEqual(expected);
    // An account that exists is never written to: the password typed now is not stored.
    expect(identity.createIdentity).toHaveBeenCalledTimes(existing ? 0 : 1);
    expect(prisma.user.update).toHaveBeenCalledTimes(existing ? 0 : 1);
  });

  it('two sign-ups for one address at once: the second is answered like a taken address', async () => {
    const { service, identity } = authService(null);
    identity.createIdentity.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
    await expect(service.registerWithPassword('a@mailbox.example', 'a-long-passphrase')).resolves.toMatchObject({ userId: null });
  });

  it('the controller returns one answer, no token, and causes the one mail that fits', async () => {
    for (const existing of [null, WAITING, VERIFIED]) {
      const { service, email } = authService(existing);
      const identityEmail = { sendVerificationBestEffort: jest.fn(async () => undefined) };
      const controller = new AuthController(service, { get: () => 'secret' } as never, identityEmail as never);
      const req = request();
      const res = response();
      const answer = await controller.registerWithPassword(
        { email: 'a@mailbox.example', password: 'a-long-passphrase' } as never,
        req,
        res as never,
      );
      expect(answer).toBe(SIGNUP_ANSWER);
      expect(res.cookie).toHaveBeenCalledTimes(1);
      const stored = (req as { session: { signup: unknown; userId?: string } }).session;
      expect(stored.userId).toBeUndefined();
      expect(identityEmail.sendVerificationBestEffort).toHaveBeenCalledTimes(existing === VERIFIED ? 0 : 1);
      expect(email.sendAlreadyRegistered).toHaveBeenCalledTimes(existing === VERIFIED ? 1 : 0);
      expect(stored.signup).toEqual({
        userId: existing === VERIFIED ? null : existing ? 'w1' : 'n1',
        own: existing === null,
        email: 'a@mailbox.example',
      });
    }
  });

  it('a body that is not JSON never marks the browser as the one that chose the password', async () => {
    const { service } = authService(null);
    const controller = new AuthController(service, { get: () => 'secret' } as never, undefined);
    const req = request(false);
    await controller.registerWithPassword({ email: 'a@mailbox.example', password: 'a-long-passphrase' } as never, req, response() as never);
    expect((req as { session: { signup: { own: boolean } } }).session.signup.own).toBe(false);
  });
});

/**
 * Pre-hijacking (Sudhodanan and Paverd, USENIX Security 2022): an account
 * registered with somebody else's address and a password of the
 * registrant's choosing must not come out of the owner's confirmation with
 * that password still on it.
 */
describe('confirming the address of a sign-up', () => {
  function build() {
    const state: Record<string, unknown> = {
      id: 'u1',
      email: 'a@mailbox.example',
      name: 'Typed Before',
      emailVerified: false,
      passwordHash: 'h',
      emailVerificationToken: mailedTokenHash('tok'),
      emailVerificationExpires: new Date(Date.now() + 60_000),
    };
    const prisma = {
      $queryRaw: emailLookup(),
      user: {
        findFirst: jest.fn(async ({ where }: { where: { emailVerificationToken: string } }) =>
          where.emailVerificationToken === state.emailVerificationToken ? { ...state } : null,
        ),
        findUnique: jest.fn(async () => null),
        update: jest.fn(async ({ data }: { data: object }) => Object.assign(state, data)),
        updateMany: jest.fn(async ({ where, data }: { where: { emailVerificationToken: string }; data: object }) => {
          if (where.emailVerificationToken !== state.emailVerificationToken) return { count: 0 };
          Object.assign(state, data);
          return { count: 1 };
        }),
      },
    };
    const accountState = {
      proveEmail: jest.fn(async () => {
        Object.assign(state, { emailVerified: true, passwordHash: null, emailVerificationToken: null });
        return true;
      }),
    };
    const email = { sendWelcome: jest.fn(async () => true) };
    const limits = { wrongCode: jest.fn(async () => undefined), codeIssued: jest.fn(async () => undefined) };
    const service = new IdentityEmailService(
      prisma as never,
      email as never,
      { get: () => 'https://login.example' } as never,
      {} as never,
      accountState as never,
      fakeSignupPolicy(),
      openMailBudget(),
      limits as never,
    );
    return { service, state, accountState, email, limits };
  }

  it('in the browser that chose the password: the account stays as it is', async () => {
    const { service, state, accountState, email } = build();
    await expect(service.verifyEmail('tok', { ownSignupUserId: 'u1' })).resolves.toEqual({
      success: true,
      message: 'Email verified successfully',
      credentialsKept: true,
    });
    expect(accountState.proveEmail).not.toHaveBeenCalled();
    expect(state).toMatchObject({ emailVerified: true, passwordHash: 'h', name: 'Typed Before' });
    expect(email.sendWelcome).toHaveBeenCalledWith({ email: 'a@mailbox.example', name: 'Typed Before' });
    await expect(service.verifyEmail('tok', { ownSignupUserId: 'u1' })).rejects.toThrow('Invalid verification token');
  });

  it.each([[undefined], ['somebody-else']])(
    'in any other browser (%s): what was on the account goes, and a token to set a new password comes back',
    async (ownSignupUserId) => {
      const { service, state, accountState, email } = build();
      const result = await service.verifyEmail('tok', { ownSignupUserId });
      expect(accountState.proveEmail).toHaveBeenCalledWith('u1', { method: 'email-verification' });
      expect(result.credentialsKept).toBe(false);
      expect(state).toMatchObject({ emailVerified: true, passwordHash: null, name: null });
      // Stored as a hash, for an hour, on the reset path.
      expect(state.passwordResetToken).toBe(mailedTokenHash(result.followUpToken as string));
      expect((state.passwordResetExpires as Date).getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
      expect(email.sendWelcome).toHaveBeenCalledWith({ email: 'a@mailbox.example', name: undefined });
    },
  );

  it('the controller takes "own" from the session of the sign-up, and from nothing else', async () => {
    const emailService = {
      verifyEmail: jest.fn(async () => ({ success: true, message: 'm', credentialsKept: false, followUpToken: 't' })),
    };
    const controller = new IdentityController({} as never, {} as never, {} as never, emailService as never, {} as never, {} as never);
    const call = (session: unknown) => controller.verifyEmail({ token: 'tok' } as never, { session } as never);

    await call({ signup: { userId: 'u1', own: true, email: 'a@mailbox.example' } });
    await call({ signup: { userId: 'u1', own: false, email: 'a@mailbox.example' } });
    await call({ userId: 'u1' });
    const answer = await call(undefined);
    expect(emailService.verifyEmail.mock.calls.map((c) => (c as unknown[])[1])).toEqual([
      { ownSignupUserId: 'u1', sessionUserId: undefined },
      { ownSignupUserId: undefined, sessionUserId: undefined },
      { ownSignupUserId: undefined, sessionUserId: 'u1' },
      { ownSignupUserId: undefined, sessionUserId: undefined },
    ]);
    expect(answer).toEqual({ success: true, message: 'm', credentials_kept: false, set_password_token: 't' });
  });
});

describe('"this wasn\'t me"', () => {
  function build(address: string | null) {
    const prisma = {
      $queryRaw: emailLookup(),
      user: { updateMany: jest.fn(async () => ({ count: 0 })) },
      magicLink: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    };
    const redis = { del: jest.fn() };
    const links = { redeem: jest.fn(async () => address) };
    const suppressions = { suppress: jest.fn(), liftFromPage: jest.fn(async () => true) };
    const unverified = { removePending: jest.fn(async () => true) };
    const identityEmail = { sendVerificationBestEffort: jest.fn() };
    const service = new MailPreferenceService(
      prisma as never,
      redis as never,
      links as never,
      suppressions as never,
      unverified as never,
      identityEmail as never,
    );
    return { service, prisma, redis, suppressions, unverified, identityEmail };
  }

  it('ends what was started with the address and lists the mailbox; the log has the domain only', async () => {
    const { service, prisma, redis, suppressions, unverified } = build('Some.One@Mailbox.Example');
    await service.notMe('token');
    expect(unverified.removePending).toHaveBeenCalledWith('Some.One@Mailbox.Example');
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { pendingEmail: { in: ['Some.One@Mailbox.Example', 'some.one@mailbox.example'] } } }),
    );
    expect(prisma.magicLink.deleteMany).toHaveBeenCalledWith({
      where: { email: { in: ['Some.One@Mailbox.Example', 'some.one@mailbox.example'] }, used: false },
    });
    expect(redis.del).toHaveBeenCalledWith('otp:code:login:email:some.one@mailbox.example');
    expect(suppressions.suppress).toHaveBeenCalledWith('Some.One@Mailbox.Example', { reason: 'not_me', source: 'page' });
    expect(String(log.mock.calls[log.mock.calls.length - 1]?.[0])).toBe(
      `${MAIL_NOT_ME_EVENT} {"domain":"mailbox.example","accountRemoved":true}`,
    );
  });

  it('a token that is unknown or was used changes nothing', async () => {
    const { service, suppressions, unverified } = build(null);
    await expect(service.notMe('token')).rejects.toMatchObject({ status: 400 });
    expect(unverified.removePending).not.toHaveBeenCalled();
    expect(suppressions.suppress).not.toHaveBeenCalled();
  });

  it('mail is allowed again only from the browser of a sign-up, and the answer is the same either way', async () => {
    const { service, suppressions, identityEmail } = build(null);
    const controller = new MailPreferenceController(service);
    await expect(controller.allow({ session: {} } as never)).resolves.toEqual({ success: true });
    expect(suppressions.liftFromPage).not.toHaveBeenCalled();

    const signup = { userId: 'u1', own: true, email: 'a@mailbox.example' };
    await expect(controller.allow({ session: { signup } } as never)).resolves.toEqual({ success: true });
    expect(suppressions.liftFromPage).toHaveBeenCalledWith('a@mailbox.example');
    expect(identityEmail.sendVerificationBestEffort).toHaveBeenCalledWith('u1');

    suppressions.liftFromPage.mockResolvedValue(false);
    identityEmail.sendVerificationBestEffort.mockClear();
    await expect(controller.allow({ session: { signup } } as never)).resolves.toEqual({ success: true });
    expect(identityEmail.sendVerificationBestEffort).not.toHaveBeenCalled();
  });

  it('the token is stored hashed, with the address, and is good once', async () => {
    const store = new Map<string, string>();
    const redis = {
      set: async (k: string, v: string) => void store.set(k, v),
      getDel: async (k: string) => {
        const v = store.get(k) ?? null;
        store.delete(k);
        return v;
      },
    };
    const links = new NotMeLinkService(redis as never);
    const token = await links.issue('a@mailbox.example');
    expect([...store.keys()].join()).not.toContain(token);
    await expect(links.redeem(token)).resolves.toBe('a@mailbox.example');
    await expect(links.redeem(token)).resolves.toBeNull();
  });
});

describe('the list of mailboxes not to write to', () => {
  function list(rows: Array<Record<string, unknown>>) {
    const prisma = {
      mailSuppression: {
        findUnique: jest.fn(async ({ where }: { where: { addressHash: string } }) =>
          rows.find((r) => r.addressHash === where.addressHash) ?? null,
        ),
        upsert: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    return { service: new MailSuppressionService(prisma as never), prisma };
  }

  it('holds every spelling of the mailbox, until the row ends', async () => {
    const hash = addressHash('someone@gmail.com');
    const { service } = list([{ addressHash: hash, expiresAt: null }]);
    await expect(service.isSuppressed('Some.One+x@googlemail.com')).resolves.toBe(true);
    await expect(service.isSuppressed('other@gmail.com')).resolves.toBe(false);
    const ended = list([{ addressHash: hash, expiresAt: new Date(Date.now() - 1000) }]);
    await expect(ended.service.isSuppressed('someone@gmail.com')).resolves.toBe(false);
  });

  it('the page lifts a "not me" row once, and no other kind', async () => {
    const { service, prisma } = list([]);
    await service.liftFromPage('a@mailbox.example');
    expect(prisma.mailSuppression.updateMany.mock.calls[0]).toEqual([
      expect.objectContaining({
        where: expect.objectContaining({ addressHash: addressHash('a@mailbox.example'), reason: 'not_me', lifts: 0 }),
        data: expect.objectContaining({ lifts: { increment: 1 } }),
      }),
    ]);
  });

  it('a renewed row keeps its count of lifts', async () => {
    const { service, prisma } = list([]);
    await service.suppress('A@Mailbox.Example ', { reason: 'not_me', source: 'page' });
    const call = (prisma.mailSuppression.upsert.mock.calls[0] as unknown[])[0] as { create: object; update: object };
    expect(call.create).toMatchObject({ address: 'a@mailbox.example', reason: 'not_me', source: 'page', expiresAt: null });
    expect(call.update).not.toHaveProperty('lifts');
  });

  function budget(proven: boolean, suppressed: boolean) {
    const store = new Set<string>();
    const redis = {
      get: async () => null,
      setIfAbsent: async (k: string) => (store.has(k) ? false : (store.add(k), true)),
      incrWithTtl: async () => 1,
    };
    const prisma = { $queryRaw: emailLookup(), user: { findUnique: async () => (proven ? { emailVerified: true } : null) } };
    return new MailBudgetService(prisma as never, redis as never, fakeSettings({}), {
      isSuppressed: async () => suppressed,
    } as never);
  }

  it('no door mails a listed mailbox; the refusal is logged with the door and the domain', async () => {
    await expect(budget(false, true).admit({ to: 'a@mailbox.example', door: 'magic-link' })).resolves.toBeNull();
    expect(String(warn.mock.calls[0]?.[0])).toBe(
      `${MAIL_SUPPRESSED_EVENT} {"door":"magic-link","domain":"mailbox.example","limit":"suppressed"}`,
    );
  });

  it('a verified owner of the address keeps getting mail, whatever the list says', async () => {
    await expect(budget(true, true).admit({ to: 'a@mailbox.example', door: 'magic-link' })).resolves.toMatchObject({
      proven: true,
    });
  });

  it('the "you already have an account" note waits like mail to a stranger does', async () => {
    const service = budget(true, false);
    const ask = () => service.admit({ to: 'a@mailbox.example', door: 'register-existing', limitProven: true });
    await expect(ask()).resolves.toMatchObject({ proven: true });
    await expect(ask()).resolves.toBeNull();
    // Ordinary mail to the owner is not held by that wait.
    await expect(service.admit({ to: 'a@mailbox.example', door: 'magic-link' })).resolves.toMatchObject({ proven: true });
  });
});

describe('unverified accounts nobody came back for', () => {
  function build(env: Record<string, string>) {
    const prisma = {
      $queryRaw: emailLookup(),
      user: {
        count: jest.fn(async () => 7),
        findMany: jest.fn(async () => [{ id: 'a' }, { id: 'b' }]),
        deleteMany: jest.fn(async () => ({ count: 2 })),
        findUnique: jest.fn(),
      },
    };
    const audit = { record: jest.fn() };
    return { service: new UnverifiedAccountsService(prisma as never, fakeSettings(env), audit as never), prisma, audit };
  }

  it('off by default: the run counts, logs the count and removes nothing', async () => {
    const { service, prisma } = build({});
    await expect(service.prune()).resolves.toEqual({ dryRun: true, count: 7 });
    expect(prisma.user.deleteMany).not.toHaveBeenCalled();
    expect(String(log.mock.calls[log.mock.calls.length - 1]?.[0])).toBe(`${UNVERIFIED_PRUNE_EVENT} {"dryRun":true,"count":7,"ttlHours":72}`);
  });

  it('on: removes what the same conditions still match', async () => {
    const { service, prisma, audit } = build({ UNVERIFIED_ACCOUNT_PRUNE_ENABLED: 'true', UNVERIFIED_ACCOUNT_TTL_HOURS: '24' });
    await expect(service.prune()).resolves.toEqual({ dryRun: false, count: 2 });
    const where = (prisma.user.deleteMany.mock.calls[0] as unknown[])[0] as { where: { AND: unknown[] } };
    expect(where.where.AND[1]).toEqual({ id: { in: ['a', 'b'] } });
    expect(where.where.AND[0]).toMatchObject({ emailVerified: false, disabledAt: null });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ event: UNVERIFIED_PRUNE_EVENT }));
  });

  it('never matches a disabled account, one without an address, or one with anything on it', () => {
    const now = new Date('2026-12-24T12:00:00Z');
    const where = build({}).service.staleWhere(now);
    expect(where).toMatchObject({
      emailVerified: false,
      email: { not: null },
      disabledAt: null,
      createdAt: { lt: new Date('2026-12-21T12:00:00Z') },
      memberships: { none: {} },
      refreshTokens: { none: {} },
      apiKeys: { none: {} },
      agents: { none: {} },
      passkeys: { none: {} },
      wallets: { none: {} },
      oauthIdentities: { none: {} },
    });
    // A TTL of 0 or nonsense is the default, never "remove at once".
    for (const bad of ['0', 'soon']) {
      expect(build({ UNVERIFIED_ACCOUNT_TTL_HOURS: bad }).service.staleWhere(now).createdAt).toEqual({
        lt: new Date('2026-12-21T12:00:00Z'),
      });
    }
  });

  it.each([
    ['verified', { emailVerified: true }],
    ['disabled by an operator', { emailVerified: false, disabledAt: new Date() }],
    ['marked banned', { emailVerified: false, passwordHash: '!banned-x' }],
  ])('"this wasn\'t me" does not remove an account that is %s', async (_label, row) => {
    const { service, prisma } = build({});
    prisma.user.findUnique.mockResolvedValue({ id: 'u1', did: 'did:x', ...row });
    await expect(service.removePending('a@mailbox.example')).resolves.toBe(false);
    expect(prisma.user.deleteMany).not.toHaveBeenCalled();
  });

  it('"this wasn\'t me" removes the account that was waiting for the address', async () => {
    const { service, prisma, audit } = build({});
    prisma.user.findUnique.mockResolvedValue({ id: 'u1', did: 'did:x', emailVerified: false });
    prisma.user.deleteMany.mockResolvedValue({ count: 1 });
    await expect(service.removePending('a@mailbox.example')).resolves.toBe(true);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ event: 'account.unverified.removed' }));
  });
});

describe('what a mail to an unproven address carries', () => {
  function build(proven: boolean) {
    const config = { get: (key: string, fallback?: string) => (key === 'FRONTEND_URL' ? 'https://login.example' : fallback) };
    const transport = new EmailTransport(config as never);
    const sent: Array<{ html: string; text: string; headers: unknown }> = [];
    (transport as unknown as { transporter: unknown }).transporter = {
      sendMail: async (mail: { html: string; text: string; headers: unknown }) => (sent.push(mail), { messageId: 'm' }),
    };
    const notMe = { issue: jest.fn(async () => 'NOTME') };
    const service = new EmailService(config as never, transport, openMailBudget(proven), notMe as never, mailLanguage());
    return { service, sent, admission: { to: 'a@mailbox.example', door: 'register' as const, proven } };
  }

  it('a "this wasn\'t me" link to a page, in every mail with a link or a code', async () => {
    const { service, sent, admission } = build(false);
    await service.sendEmailVerification(admission, 'https://login.example/verify-email?token=t');
    await service.sendMagicLink(admission, 'https://login.example/verify?token=t');
    await service.sendOtpCode(admission, '123456');
    await service.sendEmailChangeVerification(admission, 'https://login.example/verify-email?token=t');
    expect(sent).toHaveLength(4);
    for (const mail of sent) {
      expect(mail.html).toMatch(/https:\/\/login\.example\/not-me\?token(=|&#x3D;)NOTME/);
      expect(mail.text).toContain('https://login.example/not-me?token=NOTME');
      expect(mail.headers).toBe(TRANSACTIONAL_HEADERS);
    }
  });

  it('a verified owner gets none: their account is their way to stop mail', async () => {
    const { service, sent, admission } = build(true);
    await service.sendMagicLink(admission, 'https://login.example/verify?token=t');
    await service.sendOtpCode(admission, '123456');
    await service.sendAlreadyRegistered('a@mailbox.example');
    expect(sent).toHaveLength(3);
    for (const mail of sent) expect(mail.html).not.toContain('not-me');
    expect(sent[2]?.html).toContain('already has one');
  });

  it('the headers say "written by a program", and nothing about a list', () => {
    expect(TRANSACTIONAL_HEADERS).toEqual({ 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' });
  });

  it.each([
    ['<scr<script>x</script>ipt>alert(1)</script>after', 'xipt>alert(1)after'],
    ['<style>p{}</style><!-- a --><p>kept</p><script>gone()', 'kept'],
    ['a <b>bold</b> 2 > 1 <unfinished', 'a bold 2  1'],
    ['<!-- never closed <p>text</p>', ''],
  ])('the text part has no markup left in it: %s', (html, expected) => {
    const text = htmlToText(html);
    expect(text).not.toMatch(/[<>]/);
    expect(text).toBe(expected.replace(/[<>]/g, ''));
  });

  it('the text part keeps the words and the link targets', () => {
    expect(htmlToText('<h1>Hi</h1><p>Open <a href="https://x.example/a?b=1&amp;c=2">the link</a> &amp; go.</p>')).toBe(
      'Hi\nOpen the link [ https://x.example/a?b=1&c=2 ] & go.',
    );
  });
});
