import { BadRequestException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as speakeasy from 'speakeasy';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis.service';
import { FieldCrypto } from '../common/field-crypto';
import { refusal } from '../common/problem/refusal';
import { emitSecurityEvent } from '../security-events/emit';
import { secondFactorKey, secondFactorKeys } from './second-factor-keys';
import { removeBackupCodeHash } from './user-metadata';

/** What was proven: a code of the authenticator app, or one of the printed recovery codes. */
export type SecondFactorMethod = 'totp' | 'backup-code';

/** RFC 6238 time step, and how many steps either side of now are accepted (as at enrolment). */
const STEP_SECONDS = 30;
const STEP_WINDOW = 2;
/** Longer than any step stays acceptable, so an accepted step is remembered for as long as it could be replayed. */
const STEP_MEMORY_SECONDS = 10 * 60;

/** Wrong codes an account may present in a row before each further one is followed by a hold. */
export const SECOND_FACTOR_TRIES = 5;
/** The holds, in order: the fifth wrong code in a row is followed by the first, the ninth and later by the last. */
export const SECOND_FACTOR_HOLD_SECONDS = [60, 5 * 60, 15 * 60, 60 * 60, 24 * 60 * 60];
/** How long wrong codes are remembered when no right one follows. */
const TRIES_MEMORY_SECONDS = 24 * 60 * 60;

const TOTP_SHAPE = /^\d{6}$/;
const BACKUP_SHAPE = /^[0-9A-F]{8}$/;

const wrongCode = () =>
  refusal(
    new BadRequestException('Invalid verification code'),
    'invalid_code',
    'second_factor_failed',
  );

/**
 * The one check of an account's second factor, for the second step of a
 * sign-in and for a confirmation inside a session.
 *
 * Guessing is counted per account, whoever asks and from wherever. Every
 * code presented is counted before it is looked at. From the fifth in a row
 * on, a code is looked at only by the request that also starts the hold
 * that follows it, so requests arriving together cannot each have a look,
 * and each hold is longer than the one before (1 min, 5 min, 15 min, 1 h,
 * 24 h). Only a right code ends the count. It lives beside the account, not
 * beside a pending sign-in, so starting the sign-in again does not start it
 * again.
 *
 * An authenticator code is taken once: the time step it belongs to is
 * claimed in one conditional write, and a code of that step or an earlier
 * one is refused afterwards (RFC 6238 §5.2). A recovery code is removed by
 * one conditional UPDATE, so of two requests carrying it one is let through.
 */
@Injectable()
export class SecondFactorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly fieldCrypto: FieldCrypto,
  ) {}

  private key = secondFactorKey;

  /** Throws unless `code` is an unused second factor of the account; says which kind it was. */
  async verify(userId: string, code: string): Promise<SecondFactorMethod> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, twoFactorSecret: true, twoFactorEnabled: true, metadata: true },
    });
    if (!user?.twoFactorEnabled) {
      throw new BadRequestException('2FA is not enabled for this user');
    }
    const presented = code.replace(/[\s-]/g, '').toUpperCase();
    return this.counted(userId, async () => {
      if (TOTP_SHAPE.test(presented) && user.twoFactorSecret) {
        return (await this.acceptTotp(userId, user.twoFactorSecret, presented)) ? 'totp' : null;
      }
      if (BACKUP_SHAPE.test(presented)) {
        return (await this.consumeBackupCode(userId, user.metadata, presented))
          ? 'backup-code'
          : null;
      }
      return null;
    });
  }

  /**
   * A code of the authenticator whose secret is `stored`, and nothing else:
   * for turning two-factor on, when the secret is not yet the account's
   * factor, and for turning it off. Counted and remembered as in `verify`.
   */
  async verifyAuthenticator(userId: string, stored: string, code: string): Promise<void> {
    const presented = code.replace(/\s/g, '');
    await this.counted(userId, async () =>
      TOTP_SHAPE.test(presented) && (await this.acceptTotp(userId, stored, presented))
        ? 'totp'
        : null,
    );
  }

  /**
   * The factor is gone: nothing counted or remembered against it is held
   * against the one enrolled next, the steps a code may still fall in
   * included.
   */
  async forget(userId: string): Promise<void> {
    const now = Math.floor(Date.now() / 1000 / STEP_SECONDS);
    const steps = Array.from({ length: 2 * STEP_WINDOW + 3 }, (_, i) => now - STEP_WINDOW - 1 + i);
    const keys = [
      ...secondFactorKeys(userId),
      ...steps.map((s) => `${this.key('step', userId)}:${s}`),
    ];
    for (const key of keys) await this.redis.del(key);
  }

  /** Counts the try, has `look` read the code, and ends the count when it was right. */
  private async counted(
    userId: string,
    look: () => Promise<SecondFactorMethod | null>,
  ): Promise<SecondFactorMethod> {
    const hold = await this.takeTry(userId);
    const method = await look();
    if (!method) {
      if (hold) this.recordHold(userId, hold);
      throw wrongCode();
    }
    await this.redis.del(this.key('tries', userId));
    await this.redis.del(this.key('held', userId));
    return method;
  }

  /**
   * One try, counted before the code is read. Returns the hold this try
   * started, if it did: it stands when the code turns out wrong.
   */
  private async takeTry(userId: string): Promise<{ tries: number; until: number } | null> {
    const now = Date.now();
    const heldUntil = Number(await this.redis.get(this.key('held', userId)));
    if (Number.isFinite(heldUntil) && heldUntil > now) throw this.held(heldUntil - now);

    const tries = await this.redis.incrWithTtl(this.key('tries', userId), TRIES_MEMORY_SECONDS);
    if (tries < SECOND_FACTOR_TRIES) return null;
    const last = SECOND_FACTOR_HOLD_SECONDS.length - 1;
    const seconds = SECOND_FACTOR_HOLD_SECONDS[Math.min(tries - SECOND_FACTOR_TRIES, last)]!;
    const until = now + seconds * 1000;
    const started = await this.redis.setIfAbsent(this.key('held', userId), String(until), seconds);
    // Another request took this turn a moment ago: its hold is the answer.
    if (!started) throw this.held(seconds * 1000);
    return { tries, until };
  }

  private recordHold(userId: string, hold: { tries: number; until: number }): void {
    emitSecurityEvent({
      event: 'account.locked',
      subjectUserId: userId,
      reason: 'account_locked',
      details: {
        factor: 'second',
        failedCount: hold.tries,
        lockoutUntil: new Date(hold.until).toISOString(),
      },
    });
  }

  private held(leftMs: number): HttpException {
    const retryAfter = Math.max(1, Math.ceil(leftMs / 1000));
    return refusal(
      new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'second_factor_locked',
          message: `Too many wrong codes. Try again in ${retryAfter}s.`,
          retry_after: retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      ),
      'rate_limited',
      'account_locked',
    );
  }

  private async acceptTotp(userId: string, stored: string, token: string): Promise<boolean> {
    const match = speakeasy.totp.verifyDelta({
      secret: this.fieldCrypto.decrypt(stored),
      encoding: 'base32',
      token,
      window: STEP_WINDOW,
    });
    if (!match) return false;
    const step = Math.floor(Date.now() / 1000 / STEP_SECONDS) + match.delta;

    // The same step, or one before the last accepted: the code was used, or
    // was on the screen before a code that was.
    const last = Number(await this.redis.get(this.key('step', userId)));
    if (Number.isFinite(last) && step <= last) return false;
    // Of requests carrying this code together, one claims its step.
    const claimed = await this.redis.setIfAbsent(
      `${this.key('step', userId)}:${step}`,
      '1',
      STEP_MEMORY_SECONDS,
    );
    if (!claimed) return false;
    await this.redis.set(this.key('step', userId), String(step), STEP_MEMORY_SECONDS);

    await this.reencryptIfLegacy(userId, stored);
    return true;
  }

  /** `bcrypt.compare` yields to the event loop between rounds; the synchronous one held it for every hash. */
  private async consumeBackupCode(
    userId: string,
    metadata: unknown,
    code: string,
  ): Promise<boolean> {
    const stored = (metadata as Record<string, unknown> | null)?.['backupCodes'];
    const hashes = Array.isArray(stored)
      ? stored.filter((h): h is string => typeof h === 'string')
      : [];
    for (const hash of hashes) {
      if (await bcrypt.compare(code, hash)) return removeBackupCodeHash(this.prisma, userId, hash);
    }
    return false;
  }

  /**
   * Lazy at-rest migration: a legacy plaintext secret is re-written encrypted
   * the first time its account passes the check.
   */
  private async reencryptIfLegacy(userId: string, stored: string): Promise<void> {
    if (FieldCrypto.isEncrypted(stored)) return;
    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorSecret: this.fieldCrypto.encrypt(stored) },
    });
  }
}
