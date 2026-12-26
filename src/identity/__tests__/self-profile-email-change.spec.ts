import * as crypto from 'crypto';
import { IdentityController } from '../identity.controller';
import { IdentityEmailService } from '../identity-email.service';
import { IdentityMfaService } from '../identity-mfa.service';
import { SecondFactorService } from '../second-factor.service';
import * as bcrypt from 'bcryptjs';
import { selfMetadata } from '../self-profile';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { ACCOUNT_OWNED_METADATA_KEYS, PRIVILEGE_METADATA_KEYS, setAccountMetadataKey } from '../user-metadata';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { emailLookup } from '../../common/email-identity.test-fixture';
import { refusalMark } from '../../common/problem/refusal';
import { reasonOfRefusal } from '../../security-events/reasons';

// The hash cost is not what these tests are about: enabling and regenerating
// hash twenty backup codes, which at the production cost outlasts the timeout.
jest.mock('bcryptjs', () => {
  const actual = jest.requireActual<typeof import('bcryptjs')>('bcryptjs');
  return { ...actual, hash: (value: string) => actual.hash(value, 4) };
});

const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

/**
 * The self profile is an allow-list: never the raw metadata blob, never
 * two-factor material, never anything that completes an e-mail change.
 */
describe('GET /auth/identity/me returns an allow-list', () => {
  const row = {
    id: 'u',
    did: 'did:key:u',
    email: 'a@example.com',
    emailVerified: true,
    name: 'A',
    avatarUrl: null,
    bio: null,
    location: null,
    profession: null,
    passwordHash: '$2a$10$hash',
    twoFactorSecret: 'v1:encrypted',
    twoFactorEnabled: true,
    emailVerificationToken: 'verification-hash',
    passwordResetToken: 'reset-hash',
    pendingEmail: 'new@example.com',
    pendingEmailTokenHash: 'pending-hash',
    pendingEmailExpires: new Date(Date.now() + 60_000),
    metadata: {
      didPublicKey: 'pk',
      roles: ['partner'],
      backupCodes: ['$2a$10$backup'],
      pendingEmailChange: { newEmail: 'x@example.com', token: 'LEGACY-TOKEN', expires: '2099-01-01' },
      somethingAFeatureParksLater: 'internal',
    },
    createdAt: new Date(),
  };
  const controller = new IdentityController(
    { getIdentityById: async () => row } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  it('carries the profile fields and the pending change without its token', async () => {
    const me = await controller.getMe('u');
    expect(me).toMatchObject({
      id: 'u',
      email: 'a@example.com',
      pendingEmailChange: { newEmail: 'new@example.com' },
      metadata: { didPublicKey: 'pk', roles: ['partner'] },
    });
  });

  it('carries no secret column and no metadata key outside the list', async () => {
    const text = JSON.stringify(await controller.getMe('u'));
    for (const secret of [
      'hash',
      'backupCodes',
      'twoFactor',
      'v1:encrypted',
      'LEGACY-TOKEN',
      'passwordReset',
      'emailVerificationToken',
      'somethingAFeatureParksLater',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('selfMetadata ignores a blob that is not an object', () => {
    expect(selfMetadata(null)).toEqual({});
    expect(selfMetadata(['isSuperadmin'])).toEqual({});
  });
});

/** The counts are tested on their own (email-code-limits.spec.ts). */
const limits = {
  countChangeRequest: jest.fn(async () => undefined),
  codeIssued: jest.fn(async () => undefined),
  wrongCode: jest.fn(async () => undefined),
};
const noLimits = limits as never;
/** The browser signed in to the account that asked. */
const OWN = { sessionUserId: 'u' };
beforeEach(() => jest.clearAllMocks());

describe('an e-mail change completes only with the token from the mail', () => {
  function build(
    settings: Record<string, string | undefined> = {},
    account: { email: string | null } = { email: 'old@example.com' },
  ) {
    const state: Record<string, unknown> = { id: 'u', email: account.email, passwordHash: null };
    const mails: Array<{ to: string; kind: string; link?: string }> = [];
    const prisma = {
      $queryRaw: emailLookup(),
      user: {
        findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.email) return null;
          if (where.pendingEmailTokenHash) {
            return where.pendingEmailTokenHash === state.pendingEmailTokenHash ? { ...state } : null;
          }
          return { ...state };
        }),
        findFirst: jest.fn(async () => null),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(state, data)),
        updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          if ('pendingEmailTokenHash' in where && where.pendingEmailTokenHash !== state.pendingEmailTokenHash) {
            return { count: 0 };
          }
          if ('pendingEmail' in where && !state.pendingEmail) return { count: 0 };
          Object.assign(state, data);
          return { count: 1 };
        }),
      },
    };
    const email = {
      sendEmailChangeVerification: jest.fn(async (admission: { to: string }, link: string) => !!mails.push({ to: admission.to, kind: 'verify', link })),
      sendEmailChangeNotice: jest.fn(async (to: string, _n: string, stage: string) => !!mails.push({ to, kind: stage })),
    };
    const accountState = { endSessions: jest.fn(async () => ({ refreshTokensRevoked: 0 })) };
    // The settings map is read at each call, so a test can change a list
    // between the request and the completion.
    const env = { ...settings };
    const policy = fakeSignupPolicy(env);
    const service = new IdentityEmailService(
      prisma as never,
      email as never,
      { get: () => 'https://auth.example' } as never,
      {} as never,
      accountState as never,
      policy,
      openMailBudget(),
      noLimits,
    );
    return { service, state, mails, prisma, accountState, env };
  }
  const mailedToken = (mails: Array<{ link?: string }>) =>
    new URL(mails.find((m) => m.link)?.link as string).searchParams.get('token') as string;

  it('stores only the SHA-256 of the token, in columns, and never writes metadata', async () => {
    const { service, state, mails, prisma } = build();
    await service.requestEmailChange('u', 'new@example.com', '');
    const token = mailedToken(mails);
    expect(state.pendingEmail).toBe('new@example.com');
    expect(state.pendingEmailTokenHash).toBe(sha256(token));
    expect(JSON.stringify(state)).not.toContain(token);
    for (const call of prisma.user.update.mock.calls) {
      expect((call as unknown as [{ data: object }])[0].data).not.toHaveProperty('metadata');
    }
  });

  it('refuses the stored hash and any other value; the mailed token completes it once', async () => {
    const { service, state, mails, accountState } = build();
    await service.requestEmailChange('u', 'new@example.com', '');
    const token = mailedToken(mails);

    await expect(service.verifyEmail(state.pendingEmailTokenHash as string)).rejects.toThrow('Invalid verification token');
    await expect(service.verifyEmail('guess')).rejects.toThrow('Invalid verification token');
    expect(state.email).toBe('old@example.com');

    await expect(service.verifyEmail(token, OWN)).resolves.toMatchObject({ success: true });
    expect(state).toMatchObject({ email: 'new@example.com', emailVerified: true, pendingEmail: null, pendingEmailTokenHash: null });
    expect(accountState.endSessions).toHaveBeenCalledWith('u');
    await expect(service.verifyEmail(token, OWN)).rejects.toThrow('Invalid verification token');
  });

  it.each([
    ['a browser that is not signed in', {}],
    ['a browser signed in to another account', { sessionUserId: 'somebody-else' }],
    ['the browser of a sign-up that is not a session', { ownSignupUserId: 'u' }],
  ])('from %s the change does not complete, and the link keeps working', async (_who, by) => {
    const { service, state, mails, prisma, accountState } = build();
    await service.requestEmailChange('u', 'new@example.com', '');
    const token = mailedToken(mails);
    const pending = { ...state };

    const refused = await service.verifyEmail(token, by).catch((e: unknown) => e);
    expect(refused).toMatchObject({ status: 401 });
    expect(refusalMark(refused)).toEqual({ code: 'unauthenticated', reason: 'session_required' });
    expect(reasonOfRefusal(refused)).toBe('session_required');
    expect(state).toEqual(pending);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(accountState.endSessions).not.toHaveBeenCalled();
    expect(mails.map((m) => m.kind)).toEqual(['verify', 'requested']);
    // A real link in the wrong browser is not a wrong code against anybody.
    expect(limits.wrongCode).not.toHaveBeenCalled();

    await expect(service.verifyEmail(token, OWN)).resolves.toMatchObject({ success: true });
    expect(state).toMatchObject({ email: 'new@example.com', emailVerified: true, pendingEmailTokenHash: null });
    expect(accountState.endSessions).toHaveBeenCalledWith('u');
  });

  it('an expired link is refused as expired whoever presents it', async () => {
    const { service, state, mails } = build();
    await service.requestEmailChange('u', 'new@example.com', '');
    state.pendingEmailExpires = new Date(Date.now() - 1000);
    for (const by of [{}, OWN]) {
      const refused = await service.verifyEmail(mailedToken(mails), by).catch((e: unknown) => e);
      expect(refused).toMatchObject({ status: 400 });
      expect(reasonOfRefusal(refused)).toBe('token_expired');
    }
    expect(state.email).toBe('old@example.com');
  });

  it('tells the address being replaced, at the request and at completion', async () => {
    const { service, mails } = build();
    await service.requestEmailChange('u', 'new@example.com', '');
    await service.verifyEmail(mailedToken(mails), OWN);
    expect(mails.filter((m) => m.to === 'old@example.com').map((m) => m.kind)).toEqual(['requested', 'completed']);
  });

  describe('a disposable-mail address is not attached to an account that exists', () => {
    const REFUSED = 'Registration is not available for this email address';

    it.each([
      ['an account with an address', { email: 'old@example.com' }],
      ['an account with none (wallet, Telegram)', { email: null }],
    ])('refuses the request of %s before anything is written or mailed', async (_name, account) => {
      const { service, state, mails, prisma } = build({}, account);
      await expect(service.requestEmailChange('u', 'me@mailinator.com', '')).rejects.toMatchObject({
        status: 400,
        message: REFUSED,
      });
      await expect(service.requestEmailChange('u', 'me@Sub.Mailinator.com', '')).rejects.toThrow(REFUSED);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(mails).toEqual([]);
      expect(state.pendingEmail).toBeUndefined();
    });

    it('refuses a domain the operator added', async () => {
      const { service, mails } = build({ SIGNUP_BLOCKED_EMAIL_DOMAINS: 'throwaway.test' });
      await expect(service.requestEmailChange('u', 'me@throwaway.test', '')).rejects.toThrow(REFUSED);
      expect(mails).toEqual([]);
    });

    it('an allow-list entry wins', async () => {
      const { service, state, mails } = build({ SIGNUP_ALLOWED_EMAIL_DOMAINS: 'mailinator.com' });
      await service.requestEmailChange('u', 'me@mailinator.com', '');
      await expect(service.verifyEmail(mailedToken(mails), OWN)).resolves.toMatchObject({ success: true });
      expect(state).toMatchObject({ email: 'me@mailinator.com', emailVerified: true });
    });

    it('a change pending from before the rule does not complete', async () => {
      const { service, state, mails, prisma, accountState, env } = build({
        SIGNUP_ALLOWED_EMAIL_DOMAINS: 'mailinator.com',
      });
      await service.requestEmailChange('u', 'me@mailinator.com', '');
      const token = mailedToken(mails);
      delete env.SIGNUP_ALLOWED_EMAIL_DOMAINS;

      await expect(service.verifyEmail(token, OWN)).rejects.toMatchObject({ status: 400, message: REFUSED });
      expect(state.email).toBe('old@example.com');
      expect(state.emailVerified).toBeUndefined();
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
      expect(accountState.endSessions).not.toHaveBeenCalled();
    });
  });

  it('a verification link is stored as a hash too', async () => {
    const state: Record<string, unknown> = { id: 'u', email: 'a@example.com', emailVerified: false };
    let link = '';
    const prisma = {
      $queryRaw: emailLookup(),
      user: {
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(state, data)),
        findFirst: jest.fn(async ({ where }: { where: { emailVerificationToken: string } }) =>
          where.emailVerificationToken === state.emailVerificationToken ? { ...state } : null,
        ),
        findUnique: jest.fn(async () => null),
        updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          if (where.emailVerificationToken !== state.emailVerificationToken) return { count: 0 };
          Object.assign(state, data);
          return { count: 1 };
        }),
      },
    };
    const service = new IdentityEmailService(
      prisma as never,
      { sendEmailVerification: async (_to: unknown, l: string) => !!(link = l) } as never,
      { get: () => 'https://auth.example' } as never,
      { getIdentityById: async () => state } as never,
      { proveEmail: async () => true } as never,
      fakeSignupPolicy(),
      openMailBudget(),
      noLimits,
    );
    await service.resendEmailVerification('u');
    const token = new URL(link).searchParams.get('token') as string;
    expect(state.emailVerificationToken).toBe(sha256(token));
    await expect(service.verifyEmail(state.emailVerificationToken as string)).rejects.toThrow('Invalid verification token');
    await expect(service.verifyEmail(token)).resolves.toMatchObject({ success: true });
  });
});

/**
 * Platform privilege lives in users.metadata. No flow an account triggers
 * writes that object: it sets one key it owns, in one statement.
 */
describe('no account-triggered flow rewrites users.metadata', () => {
  it('the targeted write names only account-owned keys, never a privilege key', async () => {
    const prisma = { $executeRaw: jest.fn(async () => 1) };
    for (const key of PRIVILEGE_METADATA_KEYS) {
      expect(ACCOUNT_OWNED_METADATA_KEYS as readonly string[]).not.toContain(key);
      await expect(setAccountMetadataKey(prisma, 'u', { key: key as never, value: true })).rejects.toThrow(
        "not written by an account's own flow",
      );
    }
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    await setAccountMetadataKey(prisma, 'u', { key: 'backupCodes', value: [] });
    const sql = (prisma.$executeRaw.mock.calls[0] as unknown as [{ strings: string[]; values: unknown[] }])[0];
    expect(sql.strings.join('?')).toContain('jsonb_set');
    expect(sql.values).toEqual(['backupCodes', '[]', 'u']);
  });

  it('two-factor enable, disable, backup-code use and regeneration never pass metadata to an update', async () => {
    const speakeasy = jest.requireActual<typeof import('speakeasy')>('speakeasy');
    const secret = speakeasy.generateSecret({ length: 20 }).base32;
    const code = () => speakeasy.totp({ secret, encoding: 'base32' });
    // An operator's row: the flow must leave isSuperadmin exactly as the database has it.
    const row = {
      id: 'u',
      passwordHash: null,
      twoFactorSecret: secret,
      twoFactorEnabled: false,
      metadata: { isSuperadmin: true, backupCodes: [] as string[] },
    };
    const prisma = {
      $queryRaw: emailLookup(),
      user: {
        findUnique: jest.fn(async () => ({ ...row })),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(row, data)),
      },
      $executeRaw: jest.fn(async () => 1),
    };
    const crypt = { decrypt: (v: string) => v, encrypt: (v: string) => v };
    const redis = {
      get: jest.fn(async () => null),
      set: jest.fn(async () => undefined),
      del: jest.fn(async () => undefined),
      setIfAbsent: jest.fn(async () => true),
      incrWithTtl: jest.fn(async () => 1),
    };
    const secondFactor = new SecondFactorService(prisma as never, redis as never, crypt as never);
    const mfa = new IdentityMfaService(prisma as never, {} as never, crypt as never, secondFactor);

    await mfa.enable2FA('u', code());
    const { backupCodes } = await mfa.regenerateBackupCodes('u', '');
    row.metadata.backupCodes = [bcrypt.hashSync(backupCodes[0]!, 4)];
    await expect(secondFactor.verify('u', backupCodes[0]!)).resolves.toBe('backup-code');
    await mfa.disable2FA('u', code(), '');

    expect(prisma.user.update.mock.calls.length).toBeGreaterThan(0);
    for (const call of prisma.user.update.mock.calls) {
      expect((call as unknown as [{ data: object }])[0].data).not.toHaveProperty('metadata');
    }
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(4);
    expect(row.metadata.isSuperadmin).toBe(true);
  });

  it('no source file of the sign-in and identity modules writes the metadata object of a user', () => {
    const fs = jest.requireActual<typeof import('fs')>('fs');
    const path = jest.requireActual<typeof import('path')>('path');
    const roots = ['identity', 'auth', 'session', 'account'].map((d) => path.join(__dirname, '..', '..', d));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__') walk(full);
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) files.push(full);
      }
    };
    roots.forEach(walk);
    expect(files.length).toBeGreaterThan(20);
    // `metadata: {` or `metadata: something as Prisma.InputJsonValue` inside a write.
    const writes = files.filter((file) => {
      const text = fs.readFileSync(file, 'utf8');
      return /user\.(update|updateMany|upsert)\([^;]*?\bmetadata\s*:/s.test(text);
    });
    // The one allowed writer creates the blob for a brand-new account.
    expect(writes.map((f) => path.basename(f))).toEqual([]);
  });
});
