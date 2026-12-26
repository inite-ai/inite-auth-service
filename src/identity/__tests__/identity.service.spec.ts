import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { IdentityService } from '../identity.service';
import { IdentityAccountService } from '../identity-account.service';
import { IdentityEmailService } from '../identity-email.service';
import { DidService } from '../did.service';
import { EmailService } from '../../email/email.service';
import { PrismaService } from '../../prisma/prisma.service';
import * as bcrypt from 'bcryptjs';
import { assertPasswordAcceptable } from '../../auth/password-policy';
import { refusalMark } from '../../common/problem/refusal';
import { AccountStateService } from '../../account/account-state.service';
import { EmailCodeLimitsService } from '../email-code-limits.service';
import { SignupPolicyService } from '../../common/signup/signup-policy.service';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { MailBudgetService } from '../../common/mail-budget/mail-budget.service';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';

describe('IdentityService', () => {
  let accountService: IdentityAccountService;
  let emailService: IdentityEmailService;
  let accountState: { endSessions: jest.Mock; proveEmail: jest.Mock };
  let mockPrisma: {
    user: {
      findUnique: jest.Mock;
      findFirst: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      delete: jest.Mock;
    };
    wallet: {
      findUnique: jest.Mock;
      findFirst: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
      delete: jest.Mock;
    };
    refreshToken: {
      updateMany: jest.Mock;
    };
  };

  beforeEach(async () => {
    mockPrisma = {
      user: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      wallet: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        delete: jest.fn(),
      },
      refreshToken: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };

    accountState = { endSessions: jest.fn(), proveEmail: jest.fn().mockResolvedValue(true) };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IdentityService,
        IdentityAccountService,
        IdentityEmailService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AccountStateService, useValue: accountState },
        { provide: SignupPolicyService, useValue: fakeSignupPolicy() },
        { provide: MailBudgetService, useValue: openMailBudget() },
        {
          provide: EmailCodeLimitsService,
          useValue: { countChangeRequest: jest.fn(), codeIssued: jest.fn(), wrongCode: jest.fn() },
        },
        { provide: DidService, useValue: { generateDid: jest.fn().mockResolvedValue({ did: 'did:key:test', publicKey: 'pk', privateKey: 'sk' }) } },
        {
          provide: EmailService,
          useValue: {
            sendEmailVerification: jest.fn(),
            sendEmailChangeVerification: jest.fn(),
            sendWelcome: jest.fn().mockResolvedValue(true),
            sendPasswordChanged: jest.fn().mockResolvedValue(true),
          },
        },
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('https://auth.inite.ai') } },
      ],
    }).compile();

    accountService = module.get<IdentityAccountService>(IdentityAccountService);
    emailService = module.get<IdentityEmailService>(IdentityEmailService);
  });

  describe('changePassword', () => {
    it('should reject password shorter than 8 chars', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: '1', passwordHash: null });
      await expect(accountService.changePassword('1', '', 'short')).rejects.toThrow('at least 8 characters');
    });

    it('asks for no composition: eight lowercase letters are a password, as at sign-up and at a reset', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: '1', email: 'a@b.test', passwordHash: null });
      await expect(accountService.changePassword('1', '', 'lowercase')).resolves.toBeUndefined();
      expect(mockPrisma.user.update).toHaveBeenCalled();
    });

    it('refuses a short password with the code and the sentence sign-up gives', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: '1', passwordHash: null });
      const refused = await accountService.changePassword('1', '', 'Short1A').catch((e: unknown) => e);
      const atSignUp = (() => {
        try {
          assertPasswordAcceptable('Short1A');
        } catch (e) {
          return e;
        }
      })();
      expect((refused as Error).message).toBe((atSignUp as Error).message);
      expect(refusalMark(refused)?.code).toBe('validation_failed');
    });

    it('should accept valid password', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: '1', passwordHash: null });
      mockPrisma.user.update.mockResolvedValue({});
      await expect(accountService.changePassword('1', '', 'ValidPass1')).resolves.not.toThrow();
    });

    it('ends everything signed in before the change: refresh tokens, links and browser sessions', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: '1', passwordHash: null });
      mockPrisma.user.update.mockResolvedValue({});

      await accountService.changePassword('1', '', 'ValidPass1');

      // A password change is what a person does when they suspect somebody
      // else is in the account; a browser session left open would keep them in.
      expect(accountState.endSessions).toHaveBeenCalledWith('1');
      expect(mockPrisma.user.update.mock.invocationCallOrder[0] ?? Infinity).toBeLessThan(
        accountState.endSessions.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it('ends nothing when the current password is wrong', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: '1', passwordHash: await bcrypt.hash('old', 4) });
      await expect(accountService.changePassword('1', 'wrongold', 'NewPass1')).rejects.toThrow('incorrect');
      expect(accountState.endSessions).not.toHaveBeenCalled();
    });

    it('should verify current password if set', async () => {
      const hash = await bcrypt.hash('oldpass', 10);
      mockPrisma.user.findUnique.mockResolvedValue({ id: '1', passwordHash: hash });
      await expect(accountService.changePassword('1', 'wrongold', 'NewPass1')).rejects.toThrow('incorrect');
    });
  });

  describe('verifyEmail', () => {
    it('should verify email with valid token', async () => {
      const future = new Date();
      future.setHours(future.getHours() + 1);
      mockPrisma.user.findFirst.mockResolvedValueOnce({
        id: '1',
        emailVerificationToken: 'valid-token',
        emailVerificationExpires: future,
      });
      mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });

      const result = await emailService.verifyEmail('valid-token');
      expect(result.success).toBe(true);
    });

    it('should reject expired verification token', async () => {
      const past = new Date();
      past.setHours(past.getHours() - 1);
      mockPrisma.user.findFirst.mockResolvedValueOnce({
        id: '1',
        emailVerificationToken: 'expired',
        emailVerificationExpires: past,
      });

      await expect(emailService.verifyEmail('expired')).rejects.toThrow('expired');
    });
  });
});
