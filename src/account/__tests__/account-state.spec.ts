import { apiKeyTable } from '../../organizations/membership-end.test-fixture';
import { withChangeTransaction } from '../../security-events/security-events.test-fixture';
import { JwtService } from '@nestjs/jwt';
import {
  accountDisabledNoGrant,
  isAccountDisabled,
  isAdministrativeLock,
  refuseDisabledAccount,
} from '../account-state';
import { AccountStateService } from '../account-state.service';
import { AuthService } from '../../auth/auth.service';
import { OtpService } from '../../auth/otp/otp.service';
import { MagicLinkService } from '../../auth/magic-link.service';
import { FederationService } from '../../auth/federation/federation.service';
import { WalletAuthService } from '../../auth/wallet/wallet-auth.service';
import { cutSessions, sessionCutoffMiddleware } from '../../auth/session/session-cutoff';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';

/**
 * A disabled account is refused on every sign-in method and token path, and
 * cannot lift the state itself. Three markers mean disabled: the `disabledAt`
 * column, the hand-written `!banned-` password marker, and a lock an
 * operator set. The wrong-password backoff is not one of them.
 */
const HOUR = 60 * 60 * 1000;
const base = { id: 'u1', did: 'did:key:u1', email: 'a@example.com', emailVerified: true, name: null, metadata: null };
const markers = {
  column: { ...base, disabledAt: new Date(), passwordHash: null, lockoutUntil: null, failedLoginCount: 0 },
  banMarker: { ...base, disabledAt: null, passwordHash: '!banned-2026-12-24', lockoutUntil: null, failedLoginCount: 0 },
  farLock: {
    ...base,
    disabledAt: null,
    passwordHash: null,
    lockoutUntil: new Date('2099-01-01T00:00:00Z'),
    failedLoginCount: 0,
  },
  operatorLock: {
    ...base,
    disabledAt: null,
    passwordHash: '$2a$10$x',
    lockoutUntil: new Date(Date.now() + 24 * HOUR),
    failedLoginCount: 0,
  },
};
const active = { ...base, disabledAt: null, passwordHash: '$2a$10$x', lockoutUntil: null, failedLoginCount: 0 };
const cases = Object.entries(markers);

function memoryRedis() {
  const store = new Map<string, string>();
  const counts = new Map<string, number>();
  return {
    store,
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => void store.set(k, v),
    del: async (k: string) => void store.delete(k),
    getDel: async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    },
    setIfAbsent: async (k: string, v: string) => !store.has(k) && !!store.set(k, v),
    incrWithTtl: async (k: string) => {
      counts.set(k, (counts.get(k) ?? 0) + 1);
      return counts.get(k) as number;
    },
  };
}

function authService(user: unknown, accountState?: unknown) {
  const prisma = {
    user: {
      findUnique: jest.fn(async () => user),
      findFirst: jest.fn(async () => user),
      update: jest.fn(async () => user),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const identity = { getIdentityById: jest.fn(async () => user) };
  const email = { sendPasswordReset: jest.fn(async () => true) };
  const service = new AuthService(
    prisma as never,
    identity as never,
    {} as never,
    email as never,
    new JwtService({ secret: 'unit-test-only' }),
    { get: (_k: string, d?: string) => d } as never,
    { assertNotBreached: async () => undefined } as never,
    { recordAttempt: jest.fn(), auditLoginFailed: jest.fn(), recordFailedLogin: jest.fn() } as never,
    { isRs256Enabled: () => false } as never,
    {} as never,
    undefined,
    accountState as never,
    openMailBudget(),
  );
  return { service, prisma, email };
}

describe('the markers that mean disabled', () => {
  it.each(cases)('%s: disabled', (_name, user) => {
    expect(isAccountDisabled(user)).toBe(true);
  });

  it('an account with none of them is active', () => {
    expect(isAccountDisabled(active)).toBe(false);
  });

  it('the wrong-password backoff holds the password door only', () => {
    const backoff = { ...active, lockoutUntil: new Date(Date.now() + 24 * HOUR), failedLoginCount: 9 };
    expect(isAdministrativeLock(backoff)).toBe(false);
    expect(isAccountDisabled(backoff)).toBe(false);
    // The same miss count with a lock longer than the backoff ever sets is an operator's.
    expect(isAccountDisabled({ ...backoff, lockoutUntil: new Date(Date.now() + 72 * HOUR) })).toBe(true);
    // A lapsed lock is no lock.
    expect(isAccountDisabled({ ...active, lockoutUntil: new Date(Date.now() - 1000) })).toBe(false);
  });
});

describe.each(cases)('a disabled account (%s) is refused', (_name, user) => {
  it('by the account lookup behind every bearer token and session', async () => {
    await expect(authService(user).service.validateUser('u1')).rejects.toThrow('Invalid credentials');
  });

  it('a first-party token is never signed for it', () => {
    expect(() => authService(user).service.generateTokenForUser(user as never)).toThrow('Invalid credentials');
  });

  it('by the password sign-in, with the wrong-password answer', async () => {
    const row = { ...user, passwordHash: user.passwordHash ?? '$2a$10$x' };
    await expect(authService(row).service.loginWithPassword('a@example.com', 'whatever')).rejects.toThrow(
      'Invalid credentials',
    );
  });

  it('a password reset is neither mailed nor honoured, so it cannot lift the state', async () => {
    const row = { ...user, passwordResetExpires: new Date(Date.now() + HOUR) };
    const { service, prisma, email } = authService(row);
    await service.requestPasswordReset('a@example.com');
    expect(email.sendPasswordReset).not.toHaveBeenCalled();
    await expect(service.resetPassword('token', 'New-password-1')).rejects.toThrow('Invalid reset token');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('by the e-mail code', async () => {
    const redis = memoryRedis();
    let code = '';
    const mail = { sendOtpCode: async (_to: unknown, c: string) => !!(code = c) };
    const prisma = { user: { findUnique: async () => user, update: jest.fn() } };
    const policy = { isRefusedEmail: () => false };
    const otp = new OtpService(prisma as never, redis as never, mail as never, {} as never, { enabled: false } as never, policy as never, undefined, openMailBudget());
    await otp.requestEmailLoginCode('a@example.com');
    await expect(otp.verifyEmailLoginCode('a@example.com', code)).rejects.toThrow('Invalid credentials');
  });

  it('by the sign-in link', async () => {
    const link = { id: 'm', userId: 'u1', email: base.email, expiresAt: new Date(Date.now() + HOUR), oauthParams: null };
    const prisma = {
      magicLink: {
        findFirst: async () => link,
        findUnique: async () => link,
        update: async () => link,
        updateMany: async () => ({ count: 1 }),
      },
      user: { findUnique: async () => user, update: jest.fn() },
    };
    const links = new MagicLinkService(prisma as never, {} as never, {} as never);
    await expect(links.verifyMagicLink('t')).rejects.toThrow('Invalid credentials');
  });

  it('by a federated, SAML or Telegram identity', async () => {
    const prisma = { oAuthIdentity: { findUnique: async () => ({ id: 'i', user }), update: jest.fn() } };
    const federation = new FederationService(prisma as never, {} as never, {} as never, {} as never);
    const profile = { provider: 'google', subject: 's', email: base.email, emailVerified: true } as never;
    await expect(federation.resolveUser(profile)).rejects.toThrow('Invalid credentials');
    await expect(federation.findLinkedUser('telegram', '1')).rejects.toThrow('Invalid credentials');
    expect(prisma.oAuthIdentity.update).not.toHaveBeenCalled();
  });

  it('by a linked wallet', async () => {
    const redis = memoryRedis();
    const prisma = { wallet: { findUnique: async () => ({ user }) } };
    const config = { get: (_k: string, d?: string) => d };
    const wallets = new WalletAuthService(
      prisma as never,
      config as never,
      redis as never,
      {} as never,
      { signedBy: async () => true, chainId: async () => 1 } as never,
      { value: () => '' } as never,
    );
    const { message } = await wallets.createSiweChallenge('0x' + '1'.repeat(40));
    await expect(wallets.verifySiweLogin(message, '0xsig')).rejects.toThrow('Invalid credentials');
  });

  it('by the valve authorization codes, consents and device approvals share', async () => {
    const prisma = { user: { findUnique: async () => user } };
    await expect(refuseDisabledAccount(prisma, 'u1')).rejects.toThrow('Invalid credentials');
  });
});

describe('AccountStateService', () => {
  function build(user: Record<string, unknown> | null) {
    const redis = memoryRedis();
    const prisma = withChangeTransaction({
      user: { findUnique: jest.fn(async () => user), update: jest.fn(async () => user) },
      refreshToken: { updateMany: jest.fn(async () => ({ count: 2 })) },
      magicLink: { deleteMany: jest.fn(async () => ({ count: 1 })) },
      agent: { updateMany: jest.fn(async () => ({ count: 1 })) },
      apiKey: apiKeyTable(),
    });
    const audit = { record: jest.fn(async () => undefined), recordRow: jest.fn(async () => undefined) };
    return { service: new AccountStateService(prisma as never, redis as never, audit as never), prisma, redis, audit };
  }
  const id = '00000000-0000-4000-8000-000000000001';

  it('disable sets the state, withdraws mailed tokens and ends sessions, refresh tokens and agents at once', async () => {
    const { service, prisma, redis, audit } = build({ ...active, id });
    await service.disable(id, { actor: 'did:key:op', reason: 'incident' });

    const data = (prisma.user.update.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data.disabledAt).toBeInstanceOf(Date);
    expect(data).toMatchObject({ disabledReason: 'incident', passwordResetToken: null, pendingEmailTokenHash: null });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: id, revoked: false } }),
    );
    expect(prisma.agent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: id, revokedAt: null } }),
    );
    expect(prisma.magicLink.deleteMany).toHaveBeenCalledWith({ where: { userId: id } });
    expect(Number(redis.store.get(`session:cutoff:${id}`))).toBeGreaterThan(0);
    expect(audit.recordRow).toHaveBeenCalledWith(expect.objectContaining({ event: 'admin.user.disabled' }));
  });

  it('enable clears every marker; a ban marker is not kept as a password', async () => {
    const { service, prisma, audit } = build({ ...markers.banMarker, id, disabledAt: new Date(), lockoutUntil: new Date('2099-01-01') });
    await service.enable(id, { actor: 'did:key:op' });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id },
      data: { disabledAt: null, disabledReason: null, lockoutUntil: null, failedLoginCount: 0, passwordHash: null },
    });
    expect(audit.recordRow).toHaveBeenCalledWith(expect.objectContaining({ event: 'admin.user.enabled' }));
  });

  it('enable refuses an account that is not disabled', async () => {
    await expect(build({ ...active, id }).service.enable(id)).rejects.toThrow('not disabled');
  });
});

describe('a password reset ends what was signed in before it', () => {
  it('revokes refresh tokens and browser sessions through AccountStateService', async () => {
    const accountState = { endSessions: jest.fn(async () => ({ refreshTokensRevoked: 1 })) };
    const row = { ...active, passwordResetExpires: new Date(Date.now() + HOUR), passwordResetOAuthParams: null };
    const { service } = authService(row, accountState);
    await service.resetPassword('token', 'New-password-1');
    expect(accountState.endSessions).toHaveBeenCalledWith('u1');
  });
});

describe('session cutoff', () => {
  function request(session: Record<string, unknown> | undefined) {
    const req = { session } as { session?: Record<string, unknown> & { destroy?: (cb: () => void) => void } };
    if (req.session) {
      req.session.destroy = (cb: () => void) => {
        req.session = undefined;
        cb();
      };
    }
    return req;
  }
  const run = async (redis: { get: (k: string) => Promise<string | null> }, req: unknown) => {
    const next = jest.fn();
    await sessionCutoffMiddleware(redis)(req as never, {} as never, next);
    expect(next).toHaveBeenCalledTimes(1);
  };

  it('destroys a session authenticated before the cutoff, and one that carries no stamp', async () => {
    const redis = memoryRedis();
    await cutSessions(redis, 'u1', 2000);
    const older = request({ userId: 'u1', authAt: 1000 });
    const unstamped = request({ userId: 'u1' });
    await run(redis, older);
    await run(redis, unstamped);
    expect(older.session).toBeUndefined();
    expect(unstamped.session).toBeUndefined();
  });

  it('keeps a session authenticated after it, another account, and an account never cut', async () => {
    const redis = memoryRedis();
    await cutSessions(redis, 'u1', 2000);
    const newer = request({ userId: 'u1', authAt: 2000 });
    const other = request({ userId: 'u2', authAt: 1 });
    await run(redis, newer);
    await run(redis, other);
    expect(newer.session?.userId).toBe('u1');
    expect(other.session?.userId).toBe('u2');
  });

  it('ends the session when the cutoff cannot be read', async () => {
    const req = request({ userId: 'u1', authAt: Date.now() });
    await run({ get: async () => Promise.reject(new Error('redis down')) }, req);
    expect(req.session).toBeUndefined();
  });
});

describe('token endpoint', () => {
  it('answers invalid_grant for a disabled account', () => {
    expect(accountDisabledNoGrant().getResponse()).toMatchObject({ error: 'invalid_grant' });
  });
});
