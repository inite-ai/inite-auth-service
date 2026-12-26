import { Prisma } from '@prisma/client';
import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from '../auth.service';
import { AuthAccountController } from '../auth-account.controller';
import { MagicLinkService } from '../magic-link.service';
import { IdentityService } from '../../identity/identity.service';
import { EmailService } from '../../email/email.service';
import { PrismaService } from '../../prisma/prisma.service';
import { HibpService } from '../hibp.service';
import { LoginSecurityService } from '../login-security.service';
import { JwksService } from '../../common/jwks.service';
import { SignupPolicyService } from '../../common/signup/signup-policy.service';
import * as bcrypt from 'bcryptjs';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { AccountStateService } from '../../account/account-state.service';
import { MailBudgetService } from '../../common/mail-budget/mail-budget.service';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { emailLookup } from '../../common/email-identity.test-fixture';
import { problemDocument } from '../../common/problem/problem';
import { reasonOfRefusal } from '../../security-events/reasons';

describe('AuthService', () => {
  let service: AuthService;
  let module: TestingModule;
  let mockPrisma: {
    $queryRaw: jest.Mock;
    user: {
      findUnique: jest.Mock;
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    userKnownDevice: { findUnique: jest.Mock; create: jest.Mock };
  };
  let jwtService: { sign: jest.Mock; verify: jest.Mock };
  let loginSecurity: {
    recordAttempt: jest.Mock;
    auditLoginFailed: jest.Mock;
    auditLoginSuccess: jest.Mock;
    recordFailedLogin: jest.Mock;
  };

  const mockUser = {
    id: 'user-1',
    did: 'did:key:z6Mk...',
    email: 'test@example.com',
    emailVerified: true,
    name: 'Test User',
    metadata: { roles: ['user'] },
    failedLoginCount: 0,
    lockoutUntil: null,
  };

  beforeEach(async () => {
    mockPrisma = {
      $queryRaw: emailLookup(),
      user: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      userKnownDevice: {
        findUnique: jest.fn(),
        create: jest.fn(),
      },
    };
    jwtService = {
      sign: jest.fn().mockReturnValue('jwt-token'),
      verify: jest.fn(),
    };
    loginSecurity = {
      recordAttempt: jest.fn(),
      auditLoginFailed: jest.fn(),
      auditLoginSuccess: jest.fn(),
      recordFailedLogin: jest.fn().mockResolvedValue(undefined),
    };

    module = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: AccountStateService, useValue: { endSessions: jest.fn(), proveEmail: jest.fn() } },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: IdentityService, useValue: { createIdentity: jest.fn(), getIdentityById: jest.fn() } },
        { provide: MagicLinkService, useValue: {} },
        { provide: MailBudgetService, useValue: openMailBudget() },
        { provide: EmailService, useValue: { sendWelcome: jest.fn(), sendNewDeviceLogin: jest.fn(), sendPasswordReset: jest.fn().mockResolvedValue(true) } },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('https://auth.example.com') } },
        { provide: HibpService, useValue: { isEnabled: () => false, assertNotBreached: jest.fn() } },
        { provide: LoginSecurityService, useValue: loginSecurity },
        { provide: JwksService, useValue: { isRs256Enabled: () => false, verificationKeyForToken: jest.fn() } },
        { provide: SignupPolicyService, useValue: fakeSignupPolicy() },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  describe('loginWithPassword', () => {
    it('should return user and token for valid credentials', async () => {
      const hash = await bcrypt.hash('password123', 10);
      mockPrisma.user.findUnique.mockResolvedValue({ ...mockUser, passwordHash: hash });

      const result = await service.loginWithPassword('test@example.com', 'password123');
      expect(result.user.email).toBe('test@example.com');
      expect(result.accessToken).toBe('jwt-token');
    });

    it('should throw for invalid email', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(null);
      await expect(service.loginWithPassword('wrong@example.com', 'pass')).rejects.toThrow('Invalid credentials');
    });

    it('should throw for wrong password', async () => {
      const hash = await bcrypt.hash('correct', 10);
      mockPrisma.user.findUnique.mockResolvedValue({ ...mockUser, passwordHash: hash });
      await expect(service.loginWithPassword('test@example.com', 'wrong')).rejects.toThrow('Invalid credentials');
    });

    it('should throw for user without password', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ ...mockUser, passwordHash: null });
      await expect(service.loginWithPassword('test@example.com', 'pass')).rejects.toThrow('Invalid credentials');
    });
  });

  describe('account lockout', () => {
    it('answers a locked account exactly as a wrong password and an unknown address, and never tries the password', async () => {
      const hash = await bcrypt.hash('correct', 10);
      const answer = async (row: unknown, password: string) => {
        mockPrisma.user.findUnique.mockResolvedValue(row);
        const refused: unknown = await service.loginWithPassword('test@example.com', password).catch((e: unknown) => e);
        return { sent: JSON.stringify(problemDocument(refused, 'request-1')), reason: reasonOfRefusal(refused) };
      };
      const locked = await answer(
        {
          ...mockUser,
          passwordHash: hash,
          lockoutUntil: new Date(Date.now() + 60_000),
          // The shape the wrong-password backoff writes; a lock without the
          // misses is an administrative one (account-state.ts).
          failedLoginCount: 5,
        },
        'correct',
      );
      // The right password is refused while locked, and nothing is counted or cleared.
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
      expect(loginSecurity.recordFailedLogin).not.toHaveBeenCalled();
      expect(loginSecurity.recordAttempt).toHaveBeenCalledWith('locked');
      const wrong = await answer({ ...mockUser, passwordHash: hash }, 'wrong');
      const unknown = await answer(null, 'correct');

      expect(JSON.parse(locked.sent)).toMatchObject({
        status: 401,
        body: { status: 401, code: 'bad_credentials', detail: 'Invalid credentials', message: 'Invalid credentials' },
      });
      expect(locked.sent).toBe(wrong.sent);
      expect(locked.sent).toBe(unknown.sent);
      expect(locked.sent).not.toMatch(/lock|again in/i);
      expect([locked.reason, wrong.reason, unknown.reason]).toEqual(['account_locked', 'bad_credentials', 'unknown_account']);
    });

    it('allows login after lockoutUntil expires', async () => {
      const past = new Date(Date.now() - 60_000);
      const hash = await bcrypt.hash('correct', 10);
      mockPrisma.user.findUnique.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
        failedLoginCount: 5,
        lockoutUntil: past,
      });

      const result = await service.loginWithPassword('test@example.com', 'correct');
      expect(result.accessToken).toBe('jwt-token');
      // Counter+lock cleared on success
      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { failedLoginCount: 0, lockoutUntil: null },
      });
    });

    it('delegates failed-login recording to LoginSecurityService', async () => {
      const hash = await bcrypt.hash('correct', 10);
      mockPrisma.user.findUnique.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
        failedLoginCount: 2,
      });

      await expect(
        service.loginWithPassword('test@example.com', 'wrong'),
      ).rejects.toThrow('Invalid credentials');

      // Lockout backoff itself lives in LoginSecurityService (see its
      // own spec), which counts in the database.
      expect(loginSecurity.recordFailedLogin).toHaveBeenCalledWith('user-1');
      expect(loginSecurity.recordAttempt).toHaveBeenCalledWith('invalid');
      expect(loginSecurity.auditLoginFailed).toHaveBeenCalledWith(mockUser.did);
    });
  });

  describe('generateTokenForUser', () => {
    it('should generate JWT with user claims', () => {
      service.generateTokenForUser(mockUser);
      expect(jwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({
          sub: mockUser.did,
          userId: mockUser.id,
          email: mockUser.email,
        }),
        expect.objectContaining({ expiresIn: '1h' }),
      );
    });

    it('should not include metadata in token', () => {
      service.generateTokenForUser(mockUser);
      const payload = jwtService.sign.mock.calls[0][0];
      expect(payload.metadata).toBeUndefined();
    });

    // A demo token was accepted as an ordinary sign-in by Auth's own
    // endpoints: no sign-in path, and no session, ends in a first-party
    // token of a demo persona.
    it.each([
      ['marked isDemo', { ...mockUser, metadata: { isDemo: true, persona: 'manager' } }],
      ['a seeded persona address', { ...mockUser, email: 'bruno@demo.invalid', metadata: null }],
    ])('signs nothing for a demo persona (%s)', (_name, persona) => {
      expect(() => service.generateTokenForUser(persona)).toThrow(UnauthorizedException);
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('GET /auth/session/me answers a persona session as not signed in, with no token', async () => {
      const persona = { ...mockUser, id: 'u-demo', metadata: { isDemo: true } };
      jest.spyOn(service, 'validateUser').mockResolvedValue(persona as never);
      const controller = new AuthAccountController(service, {} as never);
      const body = await controller.getSessionUser({ session: { userId: 'u-demo' } } as never);
      expect(body).toEqual({ authenticated: false });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });
  });

  describe('verifyToken', () => {
    it('should return payload for valid token', async () => {
      jwtService.verify.mockReturnValue({ userId: 'user-1', sub: 'did:key:...' });
      const result = await service.verifyToken('valid-token');
      expect(result.userId).toBe('user-1');
    });

    it('should throw for invalid token', async () => {
      jwtService.verify.mockImplementation(() => { throw new Error('invalid'); });
      await expect(service.verifyToken('bad-token')).rejects.toThrow('Invalid token');
    });
  });

  describe('requestPasswordReset', () => {
    it('should not throw for non-existent email', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(null);
      await expect(service.requestPasswordReset('nonexistent@example.com')).resolves.not.toThrow();
    });

    it('answers a known address without waiting for the mail server, as it does an unknown one', async () => {
      const email = module.get(EmailService) as unknown as { sendPasswordReset: jest.Mock };
      email.sendPasswordReset.mockReturnValue(new Promise<boolean>(() => undefined));
      mockPrisma.user.findUnique.mockResolvedValue({ ...mockUser });
      mockPrisma.user.update.mockResolvedValue({});

      await expect(service.requestPasswordReset('test@example.com')).resolves.toBeUndefined();
      expect(email.sendPasswordReset).toHaveBeenCalledTimes(1);
    });

    it('a mail that cannot be sent is logged and does not change the answer', async () => {
      const email = module.get(EmailService) as unknown as { sendPasswordReset: jest.Mock };
      email.sendPasswordReset.mockRejectedValue(new Error('smtp down'));
      const logged = jest.spyOn((service as unknown as { logger: { error: (...a: unknown[]) => void } }).logger, 'error').mockImplementation(() => undefined);
      mockPrisma.user.findUnique.mockResolvedValue({ ...mockUser });
      mockPrisma.user.update.mockResolvedValue({});

      await expect(service.requestPasswordReset('test@example.com')).resolves.toBeUndefined();
      await new Promise((resolve) => setImmediate(resolve));
      expect(logged).toHaveBeenCalledWith('Failed to send password reset mail', 'smtp down');
    });

    it('should hash the reset token before saving', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ ...mockUser });
      mockPrisma.user.update.mockResolvedValue({});

      await service.requestPasswordReset('test@example.com');

      const updateCall = mockPrisma.user.update.mock.calls[0][0];
      // Token should be a hex string (SHA-256 hash), not base64url
      expect(updateCall.data.passwordResetToken).toMatch(/^[a-f0-9]{64}$/);
    });

    it('stores the /authorize flow it was requested from next to the token', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ ...mockUser });
      mockPrisma.user.update.mockResolvedValue({});
      const oauthParams = {
        clientId: 'inite-studio',
        redirectUri: 'https://app.inite.studio/callback',
        state: 's1',
        codeChallenge: 'c1',
        nonce: 'n1',
        loginHint: 'test@example.com',
      };

      await service.requestPasswordReset('test@example.com', oauthParams);

      const updateCall = mockPrisma.user.update.mock.calls[0][0];
      expect(updateCall.data.passwordResetOAuthParams).toEqual(oauthParams);
    });

    it('clears any older continuation when the request carries no flow', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ ...mockUser });
      mockPrisma.user.update.mockResolvedValue({});

      await service.requestPasswordReset('test@example.com', { clientId: undefined });

      const updateCall = mockPrisma.user.update.mock.calls[0][0];
      expect(updateCall.data.passwordResetOAuthParams).toBe(Prisma.DbNull);
    });
  });

  describe('resetPassword', () => {
    it('should throw for invalid token', async () => {
      mockPrisma.user.findFirst.mockResolvedValue(null);
      await expect(service.resetPassword('bad-token', 'N3w-long-passphrase!')).rejects.toThrow('Invalid reset token');
    });

    it('should throw for expired token', async () => {
      const expired = new Date();
      expired.setHours(expired.getHours() - 2);
      mockPrisma.user.findFirst.mockResolvedValue({
        ...mockUser,
        passwordResetToken: 'hash',
        passwordResetExpires: expired,
      });
      await expect(service.resetPassword('token', 'N3w-long-passphrase!')).rejects.toThrow('expired');
    });

    it('hands back the stored /authorize flow and clears it with the token', async () => {
      const future = new Date(Date.now() + 60 * 60 * 1000);
      const oauthParams = { clientId: 'inite-studio', redirectUri: 'https://app.inite.studio/callback' };
      mockPrisma.user.findFirst.mockResolvedValue({
        ...mockUser,
        passwordResetToken: 'hash',
        passwordResetExpires: future,
        passwordResetOAuthParams: oauthParams,
      });
      mockPrisma.user.update.mockResolvedValue({ ...mockUser });

      const result = await service.resetPassword('token', 'N3w-long-passphrase!');

      expect(result.oauthParams).toEqual(oauthParams);
      // The link and the flow it carried are taken in one conditional write,
      // before the password is set.
      expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
        where: {
          id: mockUser.id,
          passwordResetToken: expect.stringMatching(/^[0-9a-f]{64}$/),
          passwordResetExpires: { gt: expect.any(Date) },
        },
        data: {
          passwordResetToken: null,
          passwordResetExpires: null,
          passwordResetOAuthParams: Prisma.DbNull,
        },
      });
      expect(mockPrisma.user.updateMany.mock.invocationCallOrder[0] ?? Infinity).toBeLessThan(
        mockPrisma.user.update.mock.invocationCallOrder[0] ?? 0,
      );
    });

    const resettable = () => ({
      ...mockUser,
      passwordResetToken: 'hash',
      passwordResetExpires: new Date(Date.now() + 60 * 60 * 1000),
      passwordResetOAuthParams: null,
    });

    it('of two requests with one link, the one that does not find it changes nothing', async () => {
      mockPrisma.user.findFirst.mockResolvedValue(resettable());
      mockPrisma.user.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.resetPassword('token', 'N3w-long-passphrase!')).rejects.toThrow('Invalid reset token');
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it('clears the wrong-password backoff: the new password signs in at once', async () => {
      mockPrisma.user.findFirst.mockResolvedValue({ ...resettable(), failedLoginCount: 7, lockoutUntil: new Date(Date.now() + 60_000) });
      mockPrisma.user.update.mockResolvedValue({ ...mockUser });

      await service.resetPassword('token', 'N3w-long-passphrase!');

      expect(mockPrisma.user.update.mock.calls[0][0].data).toMatchObject({ failedLoginCount: 0, lockoutUntil: null });
    });

    it('refuses a password shorter than the pages allow, and leaves the link usable', async () => {
      mockPrisma.user.findFirst.mockResolvedValue(resettable());
      for (const short of ['', 'a', '1234567']) {
        await expect(service.resetPassword('token', short)).rejects.toThrow('at least 8 characters');
      }
      expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });
});
