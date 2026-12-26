import * as bcrypt from 'bcryptjs';
import { AuthService } from '../auth.service';
import { MagicLinkService } from '../magic-link.service';
import { OtpService } from '../otp/otp.service';
import { FederationService } from '../federation/federation.service';
import { FederationEmailConflictError } from '../federation/contracts/federation-email-conflict.error';
import { SamlAccountService } from '../saml/saml-account.service';
import { IdentityService } from '../../identity/identity.service';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { usersTable, type StoredUser } from '../../common/email-identity.test-fixture';

/**
 * Every sign-in door finds an account by its address in whatever case the
 * address is typed or asserted, and none of them opens a second account on
 * an address that differs from a stored one by case only. Two accounts made
 * before this rule that differ by case only are each reached by their own
 * spelling; another spelling reaches neither and creates nothing.
 */
const PASSWORD = 'a-long-passphrase';
const SPELLINGS: Array<[string, string]> = [
  ['user@example.com', 'User@Example.com'],
  ['User@Example.com', 'user@example.com'],
];
const TWINS = [{ email: 'User@Example.com' }, { email: 'USER@Example.com' }];
const THIRD = 'user@example.com';

function identityOver(table: ReturnType<typeof usersTable>) {
  let n = 0;
  const did = { generateDid: async () => ({ did: `did:key:new${++n}`, publicKey: 'k' }) };
  return new IdentityService(table.prisma as never, did as never, {} as never);
}

function authDoor(seed: Array<Partial<StoredUser>>) {
  const table = usersTable(seed);
  const magic = { generateMagicLink: jest.fn(async () => 'tok') };
  const mail = {
    sendMagicLink: jest.fn(async () => true),
    sendPasswordReset: jest.fn(async () => true),
  };
  const loginSecurity = {
    recordAttempt: jest.fn(),
    auditLoginFailed: jest.fn(),
    auditLoginSuccess: jest.fn(),
    recordFailedLogin: jest.fn(async () => undefined),
  };
  const service = new AuthService(
    table.prisma as never,
    identityOver(table),
    magic as never,
    mail as never,
    { sign: () => 'jwt' } as never,
    { get: () => 'https://login.example' } as never,
    { assertNotBreached: jest.fn() } as never,
    loginSecurity as never,
    { getKid: () => 'k' } as never,
    fakeSignupPolicy(),
    undefined,
    undefined,
    openMailBudget(),
  );
  return { service, table, magic, mail, loginSecurity };
}

describe('password sign-in, sign-up, sign-in link and reset find the account in any case', () => {
  const hash = bcrypt.hashSync(PASSWORD, 4);

  it.each(SPELLINGS)('stored as %s, signed in as %s', async (stored, typed) => {
    const { service } = authDoor([{ email: stored, passwordHash: hash }]);
    const { user } = await service.loginWithPassword(typed, PASSWORD);
    expect(user).toMatchObject({ id: 'u1', email: stored });
  });

  it.each(SPELLINGS)(
    'stored as %s, a sign-up as %s is answered as for a taken address and creates nothing',
    async (stored, typed) => {
      const { service, table } = authDoor([{ email: stored }]);
      await expect(service.registerWithPassword(typed, PASSWORD)).resolves.toEqual({
        userId: null,
        own: false,
        verifiedOwner: true,
      });
      expect(table.rows).toHaveLength(1);
    },
  );

  it.each(SPELLINGS)(
    'stored as %s, a link asked for as %s is a sign-in link for that account',
    async (stored, typed) => {
      const { service, magic } = authDoor([{ email: stored }]);
      await service.sendMagicLink(typed);
      expect(magic.generateMagicLink).toHaveBeenCalledWith(typed, 'login', expect.anything());
    },
  );

  it.each(SPELLINGS)(
    'stored as %s, a reset asked for as %s is mailed for that account',
    async (stored, typed) => {
      const { service, table, mail } = authDoor([{ email: stored }]);
      await service.requestPasswordReset(typed);
      expect(table.rows[0]?.passwordResetToken).toEqual(expect.any(String));
      expect(mail.sendPasswordReset).toHaveBeenCalledWith(
        expect.objectContaining({ to: stored }),
        expect.any(String),
        undefined,
      );
    },
  );

  it('a new address is stored in lower case', async () => {
    const { service, table } = authDoor([]);
    await service.registerWithPassword('New.Person@Example.COM', PASSWORD);
    expect(table.rows.map((r) => r.email)).toEqual(['new.person@example.com']);
  });

  it('twins: each signs in to its own account by its own spelling', async () => {
    const seed = [
      { email: 'User@Example.com', passwordHash: hash },
      { email: 'USER@Example.com', passwordHash: bcrypt.hashSync('another-long-passphrase', 4) },
    ];
    await expect(
      authDoor(seed).service.loginWithPassword('User@Example.com', PASSWORD),
    ).resolves.toMatchObject({ user: { id: 'u1' } });
    await expect(
      authDoor(seed).service.loginWithPassword('USER@Example.com', 'another-long-passphrase'),
    ).resolves.toMatchObject({
      user: { id: 'u2' },
    });
    // The other twin's password at this spelling is a wrong password, counted against this account only.
    const crossed = authDoor(seed);
    await expect(crossed.service.loginWithPassword('USER@Example.com', PASSWORD)).rejects.toThrow(
      'Invalid credentials',
    );
    expect(crossed.loginSecurity.recordFailedLogin).toHaveBeenCalledWith('u2');
  });

  it('twins: a third spelling signs in to neither, with the answer an unknown address gets', async () => {
    const { service, loginSecurity } = authDoor([
      { email: 'User@Example.com', passwordHash: hash },
      { email: 'USER@Example.com', passwordHash: hash },
    ]);
    await expect(service.loginWithPassword(THIRD, PASSWORD)).rejects.toThrow('Invalid credentials');
    expect(loginSecurity.recordFailedLogin).not.toHaveBeenCalled();
  });

  it('twins: a sign-up with a third spelling is answered like a taken address and creates nothing', async () => {
    const { service, table, mail } = authDoor(TWINS);
    await expect(service.registerWithPassword(THIRD, PASSWORD)).resolves.toEqual({
      userId: null,
      own: false,
      verifiedOwner: false,
    });
    expect(table.rows).toHaveLength(2);
    await service.requestPasswordReset(THIRD);
    expect(mail.sendPasswordReset).not.toHaveBeenCalled();
  });
});

describe('a sign-in link is stored for the account the address has', () => {
  function build(seed: Array<Partial<StoredUser>>) {
    const table = usersTable(seed);
    const magicLink = {
      create: jest.fn(async (_args: { data: { email: string; userId?: string } }) => ({})),
    };
    const service = new MagicLinkService(
      { ...table.prisma, magicLink } as never,
      identityOver(table),
      fakeSignupPolicy(),
    );
    return { service, stored: () => magicLink.create.mock.calls[0]?.[0].data };
  }

  it.each(SPELLINGS)(
    'stored as %s, asked as %s: the link names that account and the lower-case address',
    async (stored, typed) => {
      const { service, stored: row } = build([{ email: stored }]);
      await service.generateMagicLink(typed, 'login');
      expect(row()).toMatchObject({ userId: 'u1', email: 'user@example.com' });
    },
  );

  it('twins: the link names the account whose spelling was typed, and nobody for a third', async () => {
    const own = build(TWINS);
    await own.service.generateMagicLink('USER@Example.com', 'login');
    expect(own.stored()).toMatchObject({ userId: 'u2' });
    const third = build(TWINS);
    await third.service.generateMagicLink(THIRD, 'register');
    expect(third.stored()?.userId).toBeUndefined();
  });
});

describe('a sign-in link mailed before the address had an account', () => {
  function build(seed: Array<Partial<StoredUser>>, linkEmail: string) {
    const table = usersTable(seed);
    const link = {
      id: 'l1',
      token: 'h',
      email: linkEmail,
      userId: null,
      purpose: 'register',
      oauthParams: null,
      requesterHash: null,
    };
    const magicLink = {
      updateMany: jest.fn(async () => ({ count: 1 })),
      findUnique: jest.fn(async () => link),
    };
    const service = new MagicLinkService(
      { ...table.prisma, magicLink } as never,
      identityOver(table),
      fakeSignupPolicy(),
    );
    return { service, table };
  }

  it.each(SPELLINGS)(
    'signs in to the account made meanwhile as %s, the link having been asked as %s',
    async (stored, asked) => {
      const { service, table } = build([{ email: stored }], asked);
      await expect(service.verifyMagicLink('tok')).resolves.toMatchObject({
        user: { id: 'u1' },
        isNewUser: false,
      });
      expect(table.rows).toHaveLength(1);
    },
  );

  it('twins: a link for a third spelling signs in to neither and creates nothing', async () => {
    const { service, table } = build(TWINS, THIRD);
    await expect(service.verifyMagicLink('tok')).rejects.toThrow('User not found');
    expect(table.rows).toHaveLength(2);
  });
});

describe('the e-mail code signs in to the account the address has', () => {
  function build(seed: Array<Partial<StoredUser>>) {
    const table = usersTable(seed);
    const store = new Map<string, string>();
    const redis = {
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => void store.set(k, v),
      del: async (k: string) => void store.delete(k),
      getDel: async (k: string) => {
        const v = store.get(k) ?? null;
        store.delete(k);
        return v;
      },
      setIfAbsent: async () => true,
      incrWithTtl: async () => 1,
    };
    const mail = {
      sendOtpCode: jest.fn(async (_to: unknown, _code: string, _opts: { name?: string }) => true),
    };
    const service = new OtpService(
      table.prisma as never,
      redis as never,
      mail as never,
      identityOver(table),
      { enabled: false } as never,
      fakeSignupPolicy(),
      { proveEmail: async () => true } as never,
      openMailBudget(),
    );
    const codeFor = async (typed: string): Promise<string> => {
      await service.requestEmailLoginCode(typed);
      return mail.sendOtpCode.mock.calls[mail.sendOtpCode.mock.calls.length - 1]?.[1] ?? '';
    };
    return { service, table, codeFor, store };
  }

  it.each(SPELLINGS)('stored as %s, asked and answered as %s', async (stored, typed) => {
    const { service, table, codeFor } = build([{ email: stored, name: 'N' }]);
    const code = await codeFor(typed);
    await expect(service.verifyEmailLoginCode(typed, code)).resolves.toMatchObject({
      user: { id: 'u1' },
      isNewUser: false,
    });
    expect(table.rows).toHaveLength(1);
  });

  it('the code asked for in one spelling is the code for every spelling of the address', async () => {
    const { service, codeFor, store } = build([{ email: 'user@example.com' }]);
    const code = await codeFor('User@Example.com');
    expect([...store.keys()]).toContain('otp:code:login:email:user@example.com');
    await expect(service.verifyEmailLoginCode('USER@EXAMPLE.COM', code)).resolves.toMatchObject({
      user: { id: 'u1' },
    });
  });

  it('a new address gets an account stored in lower case', async () => {
    const { service, table, codeFor } = build([]);
    const code = await codeFor('New@Example.COM');
    await expect(service.verifyEmailLoginCode('New@Example.COM', code)).resolves.toMatchObject({
      isNewUser: true,
    });
    expect(table.rows.map((r) => r.email)).toEqual(['new@example.com']);
  });

  it('twins: each by its own spelling; a third spelling signs in to neither and creates nothing', async () => {
    const own = build(TWINS);
    await expect(
      own.service.verifyEmailLoginCode('USER@Example.com', await own.codeFor('USER@Example.com')),
    ).resolves.toMatchObject({
      user: { id: 'u2' },
      isNewUser: false,
    });
    const third = build(TWINS);
    const code = await third.codeFor(THIRD);
    await expect(third.service.verifyEmailLoginCode(THIRD, code)).rejects.toThrow(
      'Invalid or expired code',
    );
    expect(third.table.rows).toHaveLength(2);
  });
});

describe('an address a provider or a tenant asserts is matched in any case', () => {
  const profile = (email: string, over: object = {}) => ({
    provider: 'google',
    subject: 'sub-1',
    email,
    emailVerified: true,
    displayName: 'P',
    avatarUrl: null,
    raw: {},
    ...over,
  });

  function federation(seed: Array<Partial<StoredUser>>) {
    const table = usersTable(seed);
    const oAuthIdentity = {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async (_args: { data: { userId: string; email: string | null } }) => ({})),
    };
    const service = new FederationService(
      { ...table.prisma, oAuthIdentity } as never,
      {} as never,
      identityOver(table),
      {} as never,
    );
    return { service, table, linked: () => oAuthIdentity.create.mock.calls[0]?.[0].data };
  }

  it.each(SPELLINGS)(
    'federation: stored as %s, asserted as %s, links that account',
    async (stored, asserted) => {
      const { service, table, linked } = federation([{ email: stored }]);
      await expect(service.resolveUser(profile(asserted))).resolves.toMatchObject({
        user: { id: 'u1' },
        isNewUser: false,
      });
      expect(linked()).toMatchObject({ userId: 'u1', email: 'user@example.com' });
      expect(table.rows).toHaveLength(1);
    },
  );

  it.each(SPELLINGS)(
    'federation: an unverified assertion of %s as %s is refused, not linked',
    async (stored, asserted) => {
      const { service } = federation([{ email: stored }]);
      await expect(
        service.resolveUser(profile(asserted, { emailVerified: false })),
      ).rejects.toBeInstanceOf(FederationEmailConflictError);
    },
  );

  it('federation: a new verified address is stored in lower case', async () => {
    const { service, table } = federation([]);
    await service.resolveUser(profile('New@Example.COM'));
    expect(table.rows.map((r) => r.email)).toEqual(['new@example.com']);
  });

  it('federation: twins are each linked by their own spelling; a third spelling links neither and creates nothing', async () => {
    const own = federation(TWINS);
    await expect(own.service.resolveUser(profile('USER@Example.com'))).resolves.toMatchObject({
      user: { id: 'u2' },
    });
    const third = federation(TWINS);
    await expect(third.service.resolveUser(profile(THIRD))).rejects.toBeInstanceOf(
      FederationEmailConflictError,
    );
    expect(third.table.rows).toHaveLength(2);
    expect(third.linked()).toBeUndefined();
  });

  function saml(seed: Array<Partial<StoredUser>>) {
    const table = usersTable(seed);
    const prisma = {
      ...table.prisma,
      organization: { findUnique: async () => ({ id: 'org-acme' }) },
      oAuthIdentity: {
        findUnique: async () => null,
        create: jest.fn(async (_args: { data: { userId: string } }) => ({})),
      },
      membership: {
        findUnique: async () => ({ status: 'active', provisionedAt: new Date() }),
        create: jest.fn(async () => ({})),
      },
    };
    return { service: new SamlAccountService(prisma as never, identityOver(table)), table, prisma };
  }
  const assertion = (email: string) => profile(email, { provider: 'saml:acme' });

  it.each(SPELLINGS)(
    'SAML: stored as %s, asserted as %s, signs in that member the organisation opened',
    async (stored, asserted) => {
      const { service, table, prisma } = saml([{ email: stored }]);
      await expect(service.resolve({ companyId: 'acme' }, assertion(asserted))).resolves.toEqual({
        id: 'u1',
      });
      expect(prisma.oAuthIdentity.create.mock.calls[0]?.[0].data).toMatchObject({
        userId: 'u1',
        email: 'user@example.com',
      });
      expect(table.rows).toHaveLength(1);
    },
  );

  it('SAML: a new address is stored in lower case; a third spelling of twins is refused and creates nothing', async () => {
    const fresh = saml([]);
    await fresh.service.resolve({ companyId: 'acme' }, assertion('New@Example.COM'));
    expect(fresh.table.rows.map((r) => r.email)).toEqual(['new@example.com']);
    const third = saml(TWINS);
    await expect(third.service.resolve({ companyId: 'acme' }, assertion(THIRD))).rejects.toThrow(
      'cannot sign in through this connection',
    );
    expect(third.table.rows).toHaveLength(2);
    expect(third.prisma.membership.create).not.toHaveBeenCalled();
  });
});
