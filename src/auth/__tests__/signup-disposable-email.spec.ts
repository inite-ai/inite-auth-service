import { AuthService } from '../auth.service';
import { MagicLinkService } from '../magic-link.service';
import { OtpService } from '../otp/otp.service';
import { SIGNUP_REFUSED_MESSAGE } from '../../common/signup/signup-policy.service';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { emailLookup } from '../../common/email-identity.test-fixture';

/**
 * Every door that creates an account from an address the caller typed
 * refuses a disposable-mail one: password registration, the e-mail code and
 * the sign-in link. Blocking only one of them would move the abuse to the
 * next. An account that already exists keeps signing in.
 */
const policy = () => fakeSignupPolicy();

function authService(existing: unknown = null) {
  const prisma = { $queryRaw: emailLookup(), user: { findUnique: jest.fn(async () => existing), update: jest.fn() } };
  const identity = { createIdentity: jest.fn() };
  const magic = { generateMagicLink: jest.fn(async () => 'tok') };
  const email = { sendMagicLink: jest.fn(async () => true), sendWelcome: jest.fn() };
  const hibp = { assertNotBreached: jest.fn() };
  const service = new AuthService(
    prisma as never,
    identity as never,
    magic as never,
    email as never,
    { sign: () => 'jwt' } as never,
    { get: () => 'https://auth.example.test' } as never,
    hibp as never,
    {} as never,
    {} as never,
    policy(),
    undefined,
    undefined,
    openMailBudget(),
  );
  return { service, prisma, identity, magic, email, hibp };
}

describe('no account is created on a disposable e-mail domain', () => {
  it('password registration answers the generic refusal before any lookup or hashing', async () => {
    const { service, prisma, identity, hibp } = authService();
    await expect(
      service.registerWithPassword('someone@sub.guerrillamailblock.com', 'a-long-passphrase'),
    ).rejects.toMatchObject({ status: 400, message: SIGNUP_REFUSED_MESSAGE });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(hibp.assertNotBreached).not.toHaveBeenCalled();
    expect(identity.createIdentity).not.toHaveBeenCalled();
  });

  it('no sign-in link is sent to a new disposable address, and the call still succeeds', async () => {
    const { service, magic, email } = authService(null);
    await expect(service.sendMagicLink('someone@yopmail.com')).resolves.toBeUndefined();
    expect(magic.generateMagicLink).not.toHaveBeenCalled();
    expect(email.sendMagicLink).not.toHaveBeenCalled();
  });

  it('an existing account on such a domain still gets its sign-in link', async () => {
    const { service, magic, email } = authService({ id: 'u1', name: null });
    await service.sendMagicLink('someone@yopmail.com');
    expect(magic.generateMagicLink).toHaveBeenCalledWith('someone@yopmail.com', 'login', { oauthParams: undefined, requester: undefined });
    expect(email.sendMagicLink).toHaveBeenCalled();
  });

  it('a link issued before the domain was blocked creates nothing', async () => {
    const prisma = {
      magicLink: {
        findFirst: jest.fn(async () => ({
          id: 'm1',
          email: 'someone@mailinator.com',
          userId: null,
          expiresAt: new Date(Date.now() + 60_000),
          oauthParams: null,
        })),
        update: jest.fn(),
        updateMany: jest.fn(async () => ({ count: 1 })),
        findUnique: jest.fn(async () => ({ id: 'm1', email: 'someone@mailinator.com', userId: null, oauthParams: null })),
      },
      $queryRaw: emailLookup(),
      user: { findUnique: jest.fn(), update: jest.fn() },
    };
    const identity = { createIdentity: jest.fn() };
    const service = new MagicLinkService(prisma as never, identity as never, policy());
    await expect(service.verifyMagicLink('tok')).rejects.toMatchObject({ status: 400 });
    expect(identity.createIdentity).not.toHaveBeenCalled();
  });

  function otpService(existing: unknown = null) {
    const store = new Map<string, string>();
    const redis = {
      set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
      get: jest.fn(async (k: string) => store.get(k) ?? null),
      del: jest.fn(async (k: string) => void store.delete(k)),
      getDel: async (k: string) => {
        const v = store.get(k) ?? null;
        store.delete(k);
        return v;
      },
      incrWithTtl: (() => {
        const n = new Map<string, number>();
        return async (k: string) => {
          n.set(k, (n.get(k) ?? 0) + 1);
          return n.get(k) as number;
        };
      })(),
      setIfAbsent: jest.fn(async (k: string, v: string) => {
        if (store.has(k)) return false;
        store.set(k, v);
        return true;
      }),
    };
    let code = '';
    const mail = { sendOtpCode: jest.fn(async (_to: unknown, c: string) => ((code = c), true)) };
    const prisma = { $queryRaw: emailLookup(), user: { findUnique: jest.fn(async () => existing), update: jest.fn() } };
    const identity = { createIdentity: jest.fn() };
    const service = new OtpService(
      prisma as never,
      redis as never,
      mail as never,
      identity as never,
      { enabled: false } as never,
      policy(),
      undefined,
      openMailBudget(),
    );
    return { service, mail, identity, store, code: () => code };
  }

  it('no code is sent to a new disposable address, and the call still succeeds', async () => {
    const { service, mail, store } = otpService(null);
    await expect(service.requestEmailLoginCode('someone@sharklasers.com')).resolves.toBeUndefined();
    expect(mail.sendOtpCode).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it('an existing account on such a domain still gets its code', async () => {
    const { service, mail } = otpService({ name: null });
    await service.requestEmailLoginCode('someone@sharklasers.com');
    expect(mail.sendOtpCode).toHaveBeenCalled();
  });

  it('an ordinary address is not affected', async () => {
    const { service, mail } = otpService(null);
    await service.requestEmailLoginCode('someone@example.com');
    expect(mail.sendOtpCode).toHaveBeenCalled();
  });
});

/**
 * The per-network registration limit counts accounts actually created, by
 * every e-mail door together, right before the account is made.
 */
describe('every e-mail door counts a new account against the network', () => {
  const counting = () => {
    const signup = { ...policyStub(), countSignup: jest.fn(async () => undefined) };
    return signup;
  };
  const policyStub = () => ({
    isRefusedEmail: () => false,
    assertEmailAllowed: () => undefined,
    mayStart: async () => true,
    assertMayRegister: async () => undefined,
    admitProof: async () => undefined,
  });
  const refusing = () => ({
    ...policyStub(),
    countSignup: jest.fn(async () => {
      throw Object.assign(new Error('Too many registrations'), { status: 429 });
    }),
  });

  it('password registration counts once, and creates nothing when the network is over its limit', async () => {
    const ok = counting();
    const identity = { createIdentity: jest.fn(async () => ({ id: 'u1', email: 'a@example.com' })) };
    const prisma = {
      $queryRaw: emailLookup(),
      user: {
        findUnique: jest.fn(async () => null),
        update: jest.fn(async () => ({ id: 'u1', did: 'did:x', email: 'a@example.com', name: null })),
      },
    };
    const build = (signup: unknown) =>
      new AuthService(
        prisma as never,
        identity as never,
        {} as never,
        { sendWelcome: jest.fn(async () => true) } as never,
        { sign: () => 'jwt' } as never,
        { get: () => '' } as never,
        { assertNotBreached: jest.fn() } as never,
        {} as never,
        {} as never,
        signup as never,
        undefined,
        undefined,
        openMailBudget(),
      );
    await build(ok).registerWithPassword('a@example.com', 'correct horse battery');
    expect(ok.countSignup).toHaveBeenCalledTimes(1);
    expect(identity.createIdentity).toHaveBeenCalledTimes(1);

    await expect(
      build(refusing()).registerWithPassword('b@example.com', 'correct horse battery'),
    ).rejects.toMatchObject({ status: 429 });
    expect(identity.createIdentity).toHaveBeenCalledTimes(1);
  });

  // The answer to a sign-up is the same for a new and a taken address
  // (mail-verification.spec.ts). Were only a new one counted, a spent limit
  // would answer 429 to one and 201 to the other, and say which is which.
  it('an existing address is counted like a new one, before it is looked up', async () => {
    const ok = counting();
    const findUnique = jest.fn(async () => ({ id: 'u1', emailVerified: true }));
    const service = new AuthService(
      { $queryRaw: emailLookup(), user: { findUnique } } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { assertNotBreached: jest.fn() } as never,
      {} as never,
      {} as never,
      ok as never,
      undefined,
      undefined,
      openMailBudget(),
    );
    await expect(service.registerWithPassword('a@example.com', 'a-long-passphrase')).resolves.toMatchObject({ userId: null });
    expect(ok.countSignup).toHaveBeenCalledTimes(1);

    const refused = new AuthService(
      { $queryRaw: emailLookup(), user: { findUnique } } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { assertNotBreached: jest.fn() } as never,
      {} as never,
      {} as never,
      refusing() as never,
      undefined,
      undefined,
      openMailBudget(),
    );
    findUnique.mockClear();
    await expect(refused.registerWithPassword('a@example.com', 'a-long-passphrase')).rejects.toMatchObject({ status: 429 });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('the sign-in link counts only when it creates the account', async () => {
    const link = (userId: string | null) => ({
      id: 'm1',
      email: 'a@example.com',
      userId,
      expiresAt: new Date(Date.now() + 60_000),
      oauthParams: null,
    });
    const user = { id: 'u1', emailVerified: true };
    const prisma = (userId: string | null) => ({
      magicLink: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findUnique: jest.fn(async () => link(userId)),
      },
      $queryRaw: emailLookup(),
      user: { findUnique: jest.fn(async () => user), update: jest.fn(async () => user) },
    });
    const identity = { createIdentity: jest.fn(async () => user) };

    const ok = counting();
    await new MagicLinkService(prisma(null) as never, identity as never, ok as never).verifyMagicLink('t');
    expect(ok.countSignup).toHaveBeenCalledTimes(1);

    const existing = counting();
    await new MagicLinkService(prisma('u1') as never, identity as never, existing as never).verifyMagicLink('t');
    expect(existing.countSignup).not.toHaveBeenCalled();

    identity.createIdentity.mockClear();
    await expect(
      new MagicLinkService(prisma(null) as never, identity as never, refusing() as never).verifyMagicLink('t'),
    ).rejects.toMatchObject({ status: 429 });
    expect(identity.createIdentity).not.toHaveBeenCalled();
  });

  it('the e-mail code counts only when it creates the account', async () => {
    const run = async (existing: unknown, signup: unknown) => {
      const store = new Map<string, string>();
      const redis = {
        set: async (k: string, v: string) => void store.set(k, v),
        get: async (k: string) => store.get(k) ?? null,
        del: async (k: string) => void store.delete(k),
        getDel: async (k: string) => {
          const v = store.get(k) ?? null;
          store.delete(k);
          return v;
        },
        incrWithTtl: (() => {
          const n = new Map<string, number>();
          return async (k: string) => {
            n.set(k, (n.get(k) ?? 0) + 1);
            return n.get(k) as number;
          };
        })(),
        setIfAbsent: async (k: string, v: string) => !store.has(k) && !!store.set(k, v),
      };
      let code = '';
      const mail = { sendOtpCode: async (_to: unknown, c: string) => ((code = c), true) };
      const user = { id: 'u1', emailVerified: true };
      const identity = { createIdentity: jest.fn(async () => user) };
      const prisma = {
        $queryRaw: emailLookup(),
        user: { findUnique: jest.fn(async () => existing), update: jest.fn(async () => user) },
      };
      const otp = new OtpService(
        prisma as never,
        redis as never,
        mail as never,
        identity as never,
        { enabled: false } as never,
        signup as never,
        undefined,
        openMailBudget(),
      );
      await otp.requestEmailLoginCode('a@example.com');
      return { result: otp.verifyEmailLoginCode('a@example.com', code), identity };
    };

    const ok = counting();
    await (await run(null, ok)).result;
    expect(ok.countSignup).toHaveBeenCalledTimes(1);

    const existing = counting();
    await (await run({ id: 'u1', emailVerified: true, name: null }, existing)).result;
    expect(existing.countSignup).not.toHaveBeenCalled();

    const over = await run(null, refusing());
    await expect(over.result).rejects.toMatchObject({ status: 429 });
    expect(over.identity.createIdentity).not.toHaveBeenCalled();
  });
});
