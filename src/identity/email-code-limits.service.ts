import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis.service';
import { SettingsService } from '../common/settings/settings.service';
import {
  EMAIL_CHANGE_DAILY_LIMIT,
  EMAIL_CHANGE_DAILY_LIMIT_DEFAULT,
  EMAIL_CODE_MAX_ATTEMPTS,
  EMAIL_CODE_MAX_ATTEMPTS_DEFAULT,
} from '../common/settings/email-code-settings';
import { emitSecurityEvent } from '../security-events/emit';

const DAY_SECONDS = 24 * 3600;

/** Every column a mailed verification code lives in: clearing them burns whatever is pending. */
export const NO_PENDING_CODE = {
  emailVerificationToken: null,
  emailVerificationExpires: null,
  pendingEmail: null,
  pendingEmailTokenHash: null,
  pendingEmailExpires: null,
} as const;

/**
 * Two counts per account, both in Redis and both taken with one atomic
 * increment, so requests that arrive together are counted one by one:
 * wrong verification codes presented by a signed-in account against what it
 * has pending, and e-mail changes it asked for in a day. Counted per
 * account, never per address.
 */
@Injectable()
export class EmailCodeLimitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly settings: SettingsService,
  ) {}

  private wholeNumber(key: string, fallback: number): number {
    const n = Number.parseInt(this.settings.value(key, String(fallback)), 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  }

  private wrongKey = (userId: string): string => `email-code:wrong:${userId}`;

  /** One more e-mail change asked for by this account today; 429 past the limit. */
  async countChangeRequest(userId: string): Promise<void> {
    const limit = this.wholeNumber(EMAIL_CHANGE_DAILY_LIMIT, EMAIL_CHANGE_DAILY_LIMIT_DEFAULT);
    if (limit === 0) return;
    const count = await this.redis.incrWithTtl(`email-change:day:${userId}`, DAY_SECONDS);
    if (count <= limit) return;
    emitSecurityEvent({
      event: 'rate_limit.hit',
      bucket: 'email-change:daily',
      subjectUserId: userId,
      actor: { kind: 'person', userId },
      details: { count, limit },
    });
    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'email_change_limit',
        message: 'Too many e-mail changes requested today. Try again tomorrow.',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** A new code was mailed to this account: it starts with a clean count. */
  async codeIssued(userId: string): Promise<void> {
    await this.redis.del(this.wrongKey(userId));
  }

  /**
   * A code that matched nothing. A caller who is not signed in names no
   * account, so only the failure is recorded. A signed-in account with a
   * code pending is counted, and at the limit what it has pending is burned
   * by one conditional UPDATE: of requests arriving together, one burns it.
   */
  async wrongCode(userId: string | undefined): Promise<void> {
    if (!userId) {
      emitSecurityEvent({ event: 'email.verification_failed', reason: 'unknown_code' });
      return;
    }
    const actor = { kind: 'person', userId } as const;
    const pending = await this.prisma.user.count({
      where: {
        id: userId,
        OR: [{ emailVerificationToken: { not: null } }, { pendingEmailTokenHash: { not: null } }],
      },
    });
    if (pending === 0) {
      emitSecurityEvent({ event: 'email.verification_failed', reason: 'nothing_pending', subjectUserId: userId, actor });
      return;
    }
    const max = this.wholeNumber(EMAIL_CODE_MAX_ATTEMPTS, EMAIL_CODE_MAX_ATTEMPTS_DEFAULT);
    const attempts = await this.redis.incrWithTtl(this.wrongKey(userId), DAY_SECONDS);
    emitSecurityEvent({
      event: 'email.verification_failed',
      reason: 'wrong_code',
      subjectUserId: userId,
      actor,
      details: { attempts, max },
    });
    if (max === 0 || attempts < max) return;

    const { count } = await this.prisma.user.updateMany({
      where: {
        id: userId,
        OR: [{ emailVerificationToken: { not: null } }, { pendingEmailTokenHash: { not: null } }],
      },
      data: NO_PENDING_CODE,
    });
    await this.redis.del(this.wrongKey(userId));
    if (count === 1) {
      emitSecurityEvent({ event: 'email.code_burned', subjectUserId: userId, actor, details: { attempts } });
    }
  }
}
