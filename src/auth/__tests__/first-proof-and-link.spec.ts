import { withChangeTransaction } from '../../security-events/security-events.test-fixture';
import * as crypto from 'crypto';
import { AccountStateService } from '../../account/account-state.service';
import { MagicLinkService } from '../magic-link.service';
import { OtpService } from '../otp/otp.service';
import { FederationService } from '../federation/federation.service';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';

const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

/**
 * The first proof of an address removes what was put on the account before
 * it: whoever registered the address with a password had not proven it.
 */
describe('first proof of an address', () => {
  function store(emailVerified: boolean) {
    const row: Record<string, unknown> = {
      id: 'u1',
      did: 'did:key:u1',
      email: 'owner@example.com',
      emailVerified,
      passwordHash: '$2a$10$set-before-the-proof',
      twoFactorEnabled: true,
      disabledAt: null,
      lockoutUntil: null,
      failedLoginCount: 0,
    };
    const removed: string[] = [];
    const remove = (what: string) => jest.fn(async () => (removed.push(what), { count: 1 }));
    const prisma = {
      user: {
        findUnique: jest.fn(async () => ({ ...row })),
        update: jest.fn(async ({ data }: { data: object }) => Object.assign(row, data)),
        updateMany: jest.fn(async ({ where, data }: { where: { emailVerified?: boolean }; data: object }) => {
          if (where.emailVerified === false && row.emailVerified !== false) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }),
      },
      passkey: { deleteMany: remove('passkeys') },
      wallet: { deleteMany: remove('wallets') },
      oAuthIdentity: {
        deleteMany: remove('identities'),
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => ({})),
      },
      apiKey: { updateMany: remove('apiKeys') },
      agent: { updateMany: remove('agents') },
      refreshToken: { updateMany: remove('refreshTokens') },
      magicLink: { deleteMany: remove('links') },
      $executeRaw: jest.fn(async () => 1),
    };
    withChangeTransaction(prisma);
    const redis = { set: jest.fn(async () => undefined) };
    const audit = { recordRow: jest.fn(async () => undefined) };
    const accountState = new AccountStateService(prisma as never, redis as never, audit as never);
    return { row, removed, prisma, redis, audit, accountState };
  }
  const EVERYTHING = ['passkeys', 'wallets', 'identities', 'apiKeys', 'refreshTokens', 'links', 'agents'];

  it('removes password, passkeys, wallets, identities, two-factor, API keys, agents, tokens and sessions, and audits it', async () => {
    const { row, removed, redis, audit, accountState } = store(false);
    await expect(accountState.proveEmail('u1', { method: 'email-code' })).resolves.toBe(true);
    expect(row).toMatchObject({ emailVerified: true, passwordHash: null, twoFactorEnabled: false, twoFactorSecret: null });
    expect(removed.sort()).toEqual([...EVERYTHING, 'refreshTokens'].sort());
    expect(redis.set).toHaveBeenCalledWith('session:cutoff:u1', expect.any(String), expect.any(Number));
    expect(audit.recordRow).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'account.email_first_proof', metadata: expect.objectContaining({ method: 'email-code' }) }),
    );
  });

  it('touches nothing on an account whose address was already proven', async () => {
    const { row, removed, accountState } = store(true);
    await expect(accountState.proveEmail('u1', { method: 'email-code' })).resolves.toBe(false);
    expect(removed).toEqual([]);
    expect(row.passwordHash).toBe('$2a$10$set-before-the-proof');
  });

  it('an e-mail code on an unverified account goes through it', async () => {
    const { row, removed, prisma, accountState } = store(false);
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
    let code = '';
    const otp = new OtpService(
      prisma as never,
      redis as never,
      { sendOtpCode: async (_to: unknown, c: string) => !!(code = c) } as never,
      {} as never,
      { enabled: false } as never,
      { isRefusedEmail: () => false } as never,
      accountState,
      openMailBudget(),
    );
    await otp.requestEmailLoginCode('owner@example.com');
    const { user } = await otp.verifyEmailLoginCode('owner@example.com', code);
    expect(user.passwordHash).toBeNull();
    expect(row.emailVerified).toBe(true);
    expect(removed).toEqual(expect.arrayContaining(['passkeys', 'refreshTokens']));
  });

  it('a provider that vouches for the address goes through it before linking', async () => {
    const { row, removed, prisma, accountState } = store(false);
    const federation = new FederationService(prisma as never, {} as never, {} as never, {} as never, accountState);
    const profile = { provider: 'google', subject: 's1', email: 'owner@example.com', emailVerified: true, raw: {} };
    await federation.resolveUser(profile as never);
    expect(row.passwordHash).toBeNull();
    expect(removed).toEqual(expect.arrayContaining(['passkeys', 'identities']));
    expect(prisma.oAuthIdentity.create).toHaveBeenCalled();
  });
});

/**
 * A sign-in link: stored as a hash, used once by one conditional write, and
 * its OAuth continuation is resumed only in the browser that asked for it.
 */
describe('sign-in link', () => {
  function build() {
    const rows: Array<Record<string, unknown>> = [];
    const user = { id: 'u1', email: 'a@example.com', emailVerified: true, disabledAt: null };
    const prisma = {
      user: { findUnique: jest.fn(async () => user) },
      magicLink: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => void rows.push({ ...data })),
        // Checks and marks in one synchronous step, as one UPDATE does.
        updateMany: jest.fn(async ({ where }: { where: { token: string } }) => {
          const row = rows.find((r) => r.token === where.token && r.used === false && (r.expiresAt as Date) > new Date());
          if (!row) return { count: 0 };
          row.used = true;
          return { count: 1 };
        }),
        findUnique: jest.fn(async ({ where }: { where: { token: string } }) => rows.find((r) => r.token === where.token) ?? null),
      },
    };
    return { service: new MagicLinkService(prisma as never, {} as never, {} as never), rows, prisma };
  }
  const oauthParams = { clientId: 'app', redirectUri: 'https://app.example/cb' } as never;

  it('stores only the hash of the token; the stored value is not accepted', async () => {
    const { service, rows } = build();
    const token = await service.generateMagicLink('a@example.com', 'login');
    expect(rows[0]?.token).toBe(sha256(token));
    await expect(service.verifyMagicLink(rows[0]?.token as string)).rejects.toThrow('Invalid or expired magic link');
  });

  it('two requests carrying the link at once: one signs in', async () => {
    const { service } = build();
    const token = await service.generateMagicLink('a@example.com', 'login');
    const results = await Promise.allSettled([service.verifyMagicLink(token), service.verifyMagicLink(token)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('an expired link is refused without being used', async () => {
    const { service, rows } = build();
    const token = await service.generateMagicLink('a@example.com', 'login');
    (rows[0] as { expiresAt: Date }).expiresAt = new Date(Date.now() - 1000);
    await expect(service.verifyMagicLink(token)).rejects.toThrow('Invalid or expired magic link');
    expect(rows[0]?.used).toBe(false);
  });

  it('resumes the OAuth continuation only in the browser that asked for the link', async () => {
    const { service } = build();
    const asked = await service.generateMagicLink('a@example.com', 'login', { oauthParams, requester: 'browser-A' });
    await expect(service.verifyMagicLink(asked, 'browser-A')).resolves.toMatchObject({ oauthParams: { clientId: 'app' } });

    const other = await service.generateMagicLink('a@example.com', 'login', { oauthParams, requester: 'browser-A' });
    await expect(service.verifyMagicLink(other, 'browser-B')).resolves.toMatchObject({ oauthParams: null });

    const none = await service.generateMagicLink('a@example.com', 'login', { oauthParams, requester: 'browser-A' });
    await expect(service.verifyMagicLink(none)).resolves.toMatchObject({ oauthParams: null });
  });
});

describe('the sign-in link endpoint', () => {
  it('is a POST: fetching a link uses nothing', async () => {
    const { RequestMethod } = await import('@nestjs/common');
    const { AuthController } = await import('../auth.controller');
    const handler = AuthController.prototype.verifyMagicLink;
    expect(Reflect.getMetadata('method', handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata('path', handler)).toBe('email/verify');
  });
});
