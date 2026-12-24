import { AuthService } from '../auth.service';
import { MagicLinkService } from '../magic-link.service';
import { OtpService } from '../otp/otp.service';
import {
  SignupPolicyService,
  SIGNUP_REFUSED_MESSAGE,
} from '../../common/signup/signup-policy.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';

/**
 * Every door that creates an account from an address the caller typed
 * refuses a disposable-mail one: password registration, the e-mail code and
 * the sign-in link. Blocking only one of them would move the abuse to the
 * next. An account that already exists keeps signing in.
 */
const policy = () => new SignupPolicyService(fakeSettings({}));

function authService(existing: unknown = null) {
  const prisma = { user: { findUnique: jest.fn(async () => existing), update: jest.fn() } };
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
  );
  return { service, prisma, identity, magic, email, hibp };
}

describe('no account is created on a disposable e-mail domain', () => {
  it('password registration answers the generic refusal before any lookup or hashing', async () => {
    const { service, prisma, identity, hibp } = authService();
    await expect(
      service.registerWithPassword('someone@sub.guerrillamailblock.com', 'pw'),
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
    expect(magic.generateMagicLink).toHaveBeenCalledWith('someone@yopmail.com', 'login', undefined);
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
      },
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
      setIfAbsent: jest.fn(async (k: string, v: string) => {
        if (store.has(k)) return false;
        store.set(k, v);
        return true;
      }),
    };
    let code = '';
    const mail = { sendOtpCode: jest.fn(async (_to: string, c: string) => ((code = c), true)) };
    const prisma = { user: { findUnique: jest.fn(async () => existing), update: jest.fn() } };
    const identity = { createIdentity: jest.fn() };
    const service = new OtpService(
      prisma as never,
      redis as never,
      mail as never,
      identity as never,
      { enabled: false } as never,
      policy(),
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
