import { MagicLinkService } from '../magic-link.service';
import { OtpService } from '../otp/otp.service';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { emailLookup } from '../../common/email-identity.test-fixture';

/**
 * An address with no account asks for a link or a code, and gets an account
 * another way (a password sign-up) before the mail is used. The link or code
 * still proves the mailbox: it signs in to that account, and the request is
 * not answered with a fault that spends the proof.
 */
const taken = () => Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
const policy = {
  mayStart: async () => true,
  assertEmailAllowed: () => undefined,
  admitProof: async () => undefined,
  countSignup: async () => undefined,
};
const account = (more: Record<string, unknown> = {}) => ({
  id: 'u-made-meanwhile',
  email: 'new@example.com',
  emailVerified: true,
  disabledAt: null,
  passwordHash: null,
  ...more,
});

describe('a sign-in link for an address that got an account meanwhile', () => {
  function build(existing: Record<string, unknown> | null) {
    const rows: Array<Record<string, unknown>> = [];
    let made = false;
    const prisma = {
      // Nobody has the address until the sign-up that wins the race writes it.
      $queryRaw: emailLookup(),
      user: { findUnique: jest.fn(async () => (made ? existing : null)) },
      magicLink: {
        create: jest.fn(
          async ({ data }: { data: Record<string, unknown> }) => void rows.push({ ...data }),
        ),
        updateMany: jest.fn(async ({ where }: { where: { token: string } }) => {
          const row = rows.find((r) => r.token === where.token && r.used === false);
          if (!row) return { count: 0 };
          row.used = true;
          return { count: 1 };
        }),
        findUnique: jest.fn(
          async ({ where }: { where: { token: string } }) =>
            rows.find((r) => r.token === where.token) ?? null,
        ),
      },
    };
    const identity = {
      createIdentity: jest.fn(async (): Promise<never> => {
        made = true;
        throw taken();
      }),
    };
    return {
      service: new MagicLinkService(prisma as never, identity as never, policy as never),
      identity,
    };
  }

  it('signs in to that account, not as a new one', async () => {
    const { service, identity } = build(account());
    const token = await service.generateMagicLink('new@example.com', 'register');
    await expect(service.verifyMagicLink(token)).resolves.toMatchObject({
      user: { id: 'u-made-meanwhile' },
      isNewUser: false,
    });
    expect(identity.createIdentity).toHaveBeenCalledTimes(1);
  });

  it('signs nobody in when that account is disabled', async () => {
    const { service } = build(account({ disabledAt: new Date() }));
    const token = await service.generateMagicLink('new@example.com', 'register');
    await expect(service.verifyMagicLink(token)).rejects.toThrow('Invalid credentials');
  });

  it('passes on a failure that is not the address being taken', async () => {
    const { service, identity } = build(account());
    identity.createIdentity.mockImplementation(async () => {
      throw new Error('database is down');
    });
    const token = await service.generateMagicLink('new@example.com', 'register');
    await expect(service.verifyMagicLink(token)).rejects.toThrow('database is down');
  });
});

describe('an e-mail code for an address that got an account meanwhile', () => {
  function build(existing: Record<string, unknown>) {
    const codes = new Map<string, string>();
    const redis = {
      get: async (k: string) => codes.get(k) ?? null,
      set: async (k: string, v: string) => void codes.set(k, v),
      del: async (k: string) => void codes.delete(k),
      getDel: async (k: string) => {
        const v = codes.get(k) ?? null;
        codes.delete(k);
        return v;
      },
      setIfAbsent: async () => true,
      incrWithTtl: async () => 1,
    };
    let made = false;
    // Nobody has the address until the sign-up that wins the race writes it.
    const prisma = { $queryRaw: emailLookup(), user: { findUnique: jest.fn(async () => (made ? existing : null)) } };
    const identity = {
      createIdentity: jest.fn(async () => {
        made = true;
        throw taken();
      }),
    };
    const sent: string[] = [];
    const otp = new OtpService(
      prisma as never,
      redis as never,
      { sendOtpCode: async (_to: unknown, code: string) => sent.push(code) > 0 } as never,
      identity as never,
      { enabled: false } as never,
      policy as never,
      undefined,
      openMailBudget(),
    );
    return { otp, sent, identity };
  }

  it('signs in to that account, not as a new one', async () => {
    const { otp, sent, identity } = build(account());
    await otp.requestEmailLoginCode('new@example.com');
    await expect(otp.verifyEmailLoginCode('new@example.com', sent[0]!)).resolves.toMatchObject({
      user: { id: 'u-made-meanwhile' },
      isNewUser: false,
    });
    expect(identity.createIdentity).toHaveBeenCalledTimes(1);
  });

  it('signs nobody in when that account is disabled', async () => {
    const { otp, sent } = build(account({ disabledAt: new Date() }));
    await otp.requestEmailLoginCode('new@example.com');
    await expect(otp.verifyEmailLoginCode('new@example.com', sent[0]!)).rejects.toThrow(
      'Invalid credentials',
    );
  });
});
