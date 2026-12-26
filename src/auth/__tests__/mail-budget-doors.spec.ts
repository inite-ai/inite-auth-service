import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AuthService } from '../auth.service';
import { OtpService } from '../otp/otp.service';
import { RegisterWithPasswordDto } from '../dto/register-with-password.dto';
import { IdentityEmailService } from '../../identity/identity-email.service';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { openMailBudget, spentMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import type { MailBudgetService } from '../../common/mail-budget/mail-budget.service';
import { emailLookup } from '../../common/email-identity.test-fixture';

/**
 * Every door that mails an address asks the budget for unproven recipients
 * BEFORE it makes a link or a code. Over the budget the door answers as on
 * success, sends nothing and changes nothing: making a new link or code
 * would retire the one already in the mailbox.
 */
const UNVERIFIED = { id: 'u1', email: 'someone@mailbox.example', name: 'N', emailVerified: false };

function authService(budget: MailBudgetService, existing: unknown = null) {
  const prisma = {
    $queryRaw: emailLookup(),
    user: { findUnique: jest.fn(async () => existing), update: jest.fn(async (args: { data: object }) => ({ ...UNVERIFIED, ...args.data })) },
  };
  const identity = { createIdentity: jest.fn(async () => ({ ...UNVERIFIED })) };
  const magic = { generateMagicLink: jest.fn(async () => 'tok') };
  const email = {
    sendMagicLink: jest.fn(async () => true),
    sendWelcome: jest.fn(async () => true),
    sendPasswordReset: jest.fn(async () => true),
  };
  const service = new AuthService(
    prisma as never,
    identity as never,
    magic as never,
    email as never,
    { sign: () => 'jwt' } as never,
    { get: () => 'https://login.example' } as never,
    { assertNotBreached: jest.fn() } as never,
    {} as never,
    { getKid: () => 'k' } as never,
    fakeSignupPolicy(),
    undefined,
    undefined,
    budget,
  );
  return { service, prisma, magic, email };
}

function identityEmail(budget: MailBudgetService, user: Record<string, unknown>) {
  const prisma = {
    $queryRaw: emailLookup(),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id?: string } }) => (where.id ? user : null)),
      findFirst: jest.fn(async () => user),
      update: jest.fn(async () => user),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const email = {
    sendEmailVerification: jest.fn(async () => true),
    sendEmailChangeVerification: jest.fn(async () => true),
    sendEmailChangeNotice: jest.fn(async () => true),
    sendWelcome: jest.fn(async () => true),
  };
  const service = new IdentityEmailService(
    prisma as never,
    email as never,
    { get: () => 'https://login.example' } as never,
    { getIdentityById: async () => user } as never,
    { proveEmail: async () => true } as never,
    fakeSignupPolicy(),
    budget,
    { countChangeRequest: async () => undefined, codeIssued: async () => undefined, wrongCode: async () => undefined } as never,
  );
  return { service, prisma, email };
}

describe('a password sign-up sends one mail, and it is not the welcome', () => {
  it('registration itself sends no welcome mail', async () => {
    const { service, email } = authService(openMailBudget());
    await service.registerWithPassword('someone@mailbox.example', 'a-long-passphrase', 'N');
    expect(email.sendWelcome).not.toHaveBeenCalled();
  });

  it('the welcome mail follows the verification', async () => {
    const { service, email } = identityEmail(openMailBudget(true), { ...UNVERIFIED, emailVerificationExpires: null });
    await service.verifyEmail('token');
    expect(email.sendWelcome).toHaveBeenCalledWith({ email: 'someone@mailbox.example', name: undefined });
  });

  it('the verification mail is asked for at the `register` door', async () => {
    const budget = openMailBudget();
    const { service, email } = identityEmail(budget, UNVERIFIED);
    await service.sendVerificationBestEffort('u1');
    expect(budget.admit).toHaveBeenCalledWith({ to: 'someone@mailbox.example', door: 'register' });
    expect(email.sendEmailVerification).toHaveBeenCalledTimes(1);
  });
});

describe('over the budget a door answers as usual, sends nothing and changes nothing', () => {
  it('sign-in link: no link is made', async () => {
    const { service, magic, email } = authService(spentMailBudget());
    await expect(service.sendMagicLink('someone@mailbox.example')).resolves.toBeUndefined();
    expect(magic.generateMagicLink).not.toHaveBeenCalled();
    expect(email.sendMagicLink).not.toHaveBeenCalled();
  });

  it('password reset for an account that never proved its address: the token is not replaced', async () => {
    const { service, prisma, email } = authService(spentMailBudget(), UNVERIFIED);
    await expect(service.requestPasswordReset('someone@mailbox.example')).resolves.toBeUndefined();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(email.sendPasswordReset).not.toHaveBeenCalled();
  });

  it('e-mail code: the code already in the mailbox stays the valid one', async () => {
    const redis = { get: jest.fn(async () => null), setIfAbsent: jest.fn(async () => true), incrWithTtl: jest.fn(async () => 1), set: jest.fn(async (..._args: unknown[]) => undefined), del: jest.fn() };
    const mail = { sendOtpCode: jest.fn(async () => true) };
    const otp = new OtpService(
      { $queryRaw: emailLookup(), user: { findUnique: async () => null } } as never,
      redis as never,
      mail as never,
      {} as never,
      { enabled: false } as never,
      fakeSignupPolicy(),
      undefined,
      spentMailBudget(),
    );
    await expect(otp.requestEmailLoginCode('someone@mailbox.example')).resolves.toBeUndefined();
    // The send counter moves; the stored code and its attempts do not.
    expect(redis.set.mock.calls.map((c) => String(c[0])).filter((k) => !k.startsWith('otp:count:'))).toEqual([]);
    expect(redis.del).not.toHaveBeenCalled();
    expect(mail.sendOtpCode).not.toHaveBeenCalled();
  });

  it('resend of the verification mail: the link is not replaced', async () => {
    const { service, prisma, email } = identityEmail(spentMailBudget(), UNVERIFIED);
    await expect(service.resendEmailVerification('u1')).resolves.toBeUndefined();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(email.sendEmailVerification).not.toHaveBeenCalled();
  });

  it('e-mail change: no link is made or mailed, and the account reads its request as any other', async () => {
    const { service, prisma, email } = identityEmail(spentMailBudget(), { id: 'u1', email: 'old@mailbox.example', passwordHash: null });
    await expect(service.requestEmailChange('u1', 'new@mailbox.example', '')).resolves.toBeUndefined();
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { pendingEmail: 'new@mailbox.example', pendingEmailTokenHash: null, pendingEmailExpires: expect.any(Date) },
    });
    expect(email.sendEmailChangeVerification).not.toHaveBeenCalled();
    await new Promise((resolve) => setImmediate(resolve));
    expect(email.sendEmailChangeNotice).toHaveBeenCalledWith('old@mailbox.example', 'new@mailbox.example', 'requested');
  });

  it('a first address asked for at the change door: nothing is parked and nothing is mailed', async () => {
    const { service, prisma, email } = identityEmail(spentMailBudget(), { id: 'u1', email: null, passwordHash: null });
    await expect(service.requestEmailChange('u1', 'new@mailbox.example', '')).resolves.toBeUndefined();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(email.sendEmailChangeVerification).not.toHaveBeenCalled();
    expect(email.sendEmailChangeNotice).not.toHaveBeenCalled();
  });

  it('each door names itself to the budget', async () => {
    const budget = openMailBudget();
    const auth = authService(budget, UNVERIFIED);
    await auth.service.sendMagicLink('someone@mailbox.example');
    await auth.service.requestPasswordReset('someone@mailbox.example');
    const change = identityEmail(budget, { id: 'u1', email: 'old@mailbox.example', passwordHash: null });
    await change.service.requestEmailChange('u1', 'new@mailbox.example', '');
    const doors = (budget.admit as jest.Mock).mock.calls.map((c) => (c[0] as { door: string }).door);
    expect(doors).toEqual(['magic-link', 'password-reset', 'email-change']);
  });
});

describe('the name typed at sign-up', () => {
  const errors = (name: unknown) =>
    validateSync(plainToInstance(RegisterWithPasswordDto, { email: 'a@b.example', password: 'pw', name }), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it.each(['Ada Lovelace', "Zoë O'Neil", 'Иван Петров-Водкин', 'J. R. R. Tolkien', 'john.smith+shop', '李小龍'])(
    'accepts %s',
    (name) => expect(errors(name)).toHaveLength(0),
  );

  it.each([
    '<a href="https://evil.example">x</a>',
    'see https://evil.example',
    'a@b.example',
    'line\nbreak',
    'x'.repeat(81),
    'tab\there',
  ])('refuses %j', (name) => expect(errors(name).length).toBeGreaterThan(0));

  it('stays optional', () => expect(errors(undefined)).toHaveLength(0));
});
