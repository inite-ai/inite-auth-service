import { Test, TestingModule } from '@nestjs/testing';
import { LoginSecurityService } from '../login-security.service';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../../email/email.service';
import { MetricsService } from '../../common/metrics.service';
import { RedisService } from '../../common/redis.service';
import { OAuthAuditService } from '../../audit/oauth-audit.service';

const mockMetrics = () => ({
  authAttempts: { inc: jest.fn() },
  accountLockouts: { inc: jest.fn() },
});

describe('LoginSecurityService', () => {
  let service: LoginSecurityService;
  let prisma: { user: { update: jest.Mock; findUnique: jest.Mock } };
  let metrics: ReturnType<typeof mockMetrics>;
  let redis: { setIfAbsent: jest.Mock };

  beforeEach(async () => {
    prisma = { user: { update: jest.fn(), findUnique: jest.fn() } };
    metrics = mockMetrics();
    // setIfAbsent=false => notifications suppressed (debounced) by default
    redis = { setIfAbsent: jest.fn().mockResolvedValue(false) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LoginSecurityService,
        { provide: PrismaService, useValue: prisma },
        { provide: EmailService, useValue: { sendAccountLocked: jest.fn(), sendFailedLoginThreshold: jest.fn() } },
        { provide: MetricsService, useValue: metrics },
        { provide: RedisService, useValue: redis },
        { provide: OAuthAuditService, useValue: { record: jest.fn().mockResolvedValue(undefined) } },
      ],
    }).compile();

    service = module.get<LoginSecurityService>(LoginSecurityService);
  });

  describe('recordFailedLogin (exponential-backoff lockout)', () => {
    /** The count the database answers with after its own increment. */
    const counted = (count: number) => prisma.user.update.mockResolvedValueOnce({ failedLoginCount: count });

    it('counts in the database, not from a number read before the password was compared', async () => {
      counted(3);
      await service.recordFailedLogin('user-1');

      expect(prisma.user.update).toHaveBeenCalledTimes(1);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { failedLoginCount: { increment: 1 } },
        select: { failedLoginCount: true },
      });
      expect(metrics.accountLockouts.inc).not.toHaveBeenCalled();
    });

    it('wrong guesses that arrive together each count: the fifth locks', async () => {
      // Five requests that all read "0 so far" before any of them wrote.
      for (const count of [1, 2, 3, 4, 5]) counted(count);
      await Promise.all([1, 2, 3, 4, 5].map(() => service.recordFailedLogin('user-1')));

      const locks = prisma.user.update.mock.calls.filter(([call]) => call.data.lockoutUntil);
      expect(locks).toHaveLength(1);
      expect(metrics.accountLockouts.inc).toHaveBeenCalledTimes(1);
    });

    it('triggers a 1-minute lockout on the 5th failed attempt', async () => {
      const before = Date.now();
      counted(5);
      await service.recordFailedLogin('user-1');
      const after = Date.now();

      const call = prisma.user.update.mock.calls[1][0];
      expect(call.where).toEqual({ id: 'user-1' });
      const lockMs = call.data.lockoutUntil.getTime();
      expect(lockMs).toBeGreaterThanOrEqual(before + 60_000 - 50);
      expect(lockMs).toBeLessThanOrEqual(after + 60_000 + 50);
      expect(metrics.accountLockouts.inc).toHaveBeenCalled();
    });

    it('escalates the lockout window with each subsequent failure', async () => {
      const before = Date.now();
      counted(9); // the 9th => 24h
      await service.recordFailedLogin('user-1');

      const call = prisma.user.update.mock.calls[1][0];
      expect(call.data.lockoutUntil.getTime()).toBeGreaterThanOrEqual(
        before + 24 * 60 * 60 * 1000 - 100,
      );
    });

    it('debounces the account-locked email via redis setIfAbsent', async () => {
      counted(5); // crosses into lockout
      await service.recordFailedLogin('user-1');
      // setIfAbsent resolved false => suppressed => no user lookup for email
      expect(redis.setIfAbsent).toHaveBeenCalled();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('recordAttempt', () => {
    it('increments the per-result attempt counter', () => {
      service.recordAttempt('success');
      expect(metrics.authAttempts.inc).toHaveBeenCalledWith({ result: 'success' });
    });
  });
});
