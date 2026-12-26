import {
  Injectable,
  Optional,
  Inject,
  BadRequestException,
  UnauthorizedException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { User } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis.service';
import { EmailService } from '../../email/email.service';
import { IdentityService } from '../../identity/identity.service';
import { LoggerService } from '../../common/logger.service';
import { SMS_PROVIDER, SmsProvider } from './sms/sms-provider.interface';
import { MailBudgetService, requireMailBudget, type MailDoor } from '../../common/mail-budget/mail-budget.service';
import { SignupPolicyService } from '../../common/signup/signup-policy.service';
import { logAccountCreated } from '../../common/signup/account-created';
import { assertAccountActive } from '../../account/account-state';
import { AccountStateService, requireAccountState } from '../../account/account-state.service';
import { refusal } from '../../common/problem/refusal';
import type { RefusalReason } from '../../common/problem/refusal-reasons';
import { noteAttempt } from '../../security-events/attempt';
import { emailTaken, findUserByEmail, normaliseEmail } from '../../common/email-identity';

export type OtpChannel = 'email' | 'sms';
export type OtpPurpose = 'login' | 'mfa';

/** One answer for every code that does not work; why is for the security event only. */
const invalidCode = (reason: RefusalReason): UnauthorizedException =>
  refusal(new UnauthorizedException('Invalid or expired code'), 'invalid_code', reason);

const CODE_TTL_SECONDS = 600; // 10 minutes
const MAX_ATTEMPTS = 5; // wrong tries before the code is burned
const COOLDOWN_SECONDS = 30; // min gap between sends to one subject
const MAX_SENDS_PER_HOUR = 6; // hard cap per subject per rolling hour

interface OtpRecord {
  codeHash: string;
  expiresAt: number;
}

/**
 * Email/SMS one-time-passcode factor. Codes are 6 digits, stored only as a
 * SHA-256 hash in Redis, single-use, attempt-limited, rate-limited and
 * time-boxed. Used both as a primary login factor (channel email, purpose
 * login) and as a step-up second factor (purpose mfa).
 */
@Injectable()
export class OtpService {
  private readonly logger = new LoggerService();

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly email: EmailService,
    private readonly identityService: IdentityService,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    private readonly signupPolicy: SignupPolicyService,
    @Optional() private readonly accountState?: AccountStateService,
    @Optional() private readonly mailBudgetService?: MailBudgetService,
  ) {
    this.logger.setContext('OtpService');
  }

  /** Whether the SMS channel is usable (provider configured). */
  get smsEnabled(): boolean {
    return this.sms.enabled;
  }

  // ───────────────────────────── login factor ─────────────────────────────

  /** Send a login code to an email address. Generic by design (no account
   *  enumeration — the caller always returns the same response). */
  async requestEmailLoginCode(email: string): Promise<void> {
    const user = await findUserByEmail(this.prisma, email, { select: { id: true, name: true } });
    noteAttempt({ userId: user?.id });
    // A code to a disposable-mail address would create the account on
    // verify. Nothing is sent; the caller's answer stays the generic one.
    if (!user && !(await this.signupPolicy.mayStart(email, 'email-code'))) {
      this.logger.warn('OTP not sent: sign-up refused for this address');
      return noteAttempt({ reason: 'blocked_domain' });
    }
    await this.generateAndSend({
      subject: `login:email:${normaliseEmail(email)}`,
      channel: 'email',
      door: 'email-code',
      sendTo: email,
      name: user?.name ?? undefined,
    });
  }

  /** Verify a login code and resolve (or JIT-create) the user. */
  async verifyEmailLoginCode(
    email: string,
    code: string,
  ): Promise<{ user: User; isNewUser: boolean }> {
    // Whose account the code is tried on, for the security event: asked for
    // every address alike, before the code is looked at.
    const tried = await findUserByEmail(this.prisma, email, { select: { id: true } });
    noteAttempt({ userId: tried?.id });
    const putBack = await this.verify(`login:email:${normaliseEmail(email)}`, code);
    try {
      return await this.resolveOrCreateUser(email);
    } catch (error: unknown) {
      // Over a sign-up limit: the code was right and nothing came of it, so
      // it works again when the limit has room.
      if (error instanceof HttpException && error.getStatus() === 429) await putBack();
      throw error;
    }
  }

  // ─────────────────────────── step-up (MFA) factor ───────────────────────

  /** Send a step-up code to an already-authenticated user. */
  async requestMfaCode(
    userId: string,
    channel: OtpChannel,
    phone?: string,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true, name: true },
    });
    if (!user) throw refusal(new UnauthorizedException('User not found'), 'unauthenticated');

    if (channel === 'email') {
      // Only the account's own address, and only once its holder has proven
      // it: an address somebody merely typed at sign-up gets no mail from here.
      if (!user.email || !user.emailVerified) {
        throw new BadRequestException({
          error: 'email_not_verified',
          message: 'The account has no verified e-mail address',
        });
      }
      await this.generateAndSend({
        subject: `mfa:${userId}`,
        channel: 'email',
        door: 'mfa-code',
        sendTo: user.email,
        name: user.name ?? undefined,
      });
      return;
    }

    // A number the caller types proves nothing about the account, and this
    // server stores no verified number yet: the SMS step-up is refused
    // rather than sent wherever the request says.
    void phone;
    if (!this.sms.enabled) throw refusal(new BadRequestException('SMS channel is not configured'), 'invalid_request');
    throw refusal(new BadRequestException('SMS step-up is unavailable: the account has no verified phone number'), 'invalid_request');
  }

  /** Verify a step-up code for an authenticated user. */
  async verifyMfaCode(userId: string, code: string): Promise<boolean> {
    await this.verify(`mfa:${userId}`, code);
    return true;
  }

  // ──────────────────────────────── core ──────────────────────────────────

  private async generateAndSend(opts: {
    subject: string;
    channel: OtpChannel;
    sendTo: string;
    door: MailDoor;
    name?: string;
  }): Promise<void> {
    if (opts.channel === 'sms' && !this.sms.enabled) {
      throw refusal(new BadRequestException('SMS channel is not configured'), 'invalid_request');
    }

    await this.enforceRateLimits(opts.subject);

    // Asked before the code is made: a new code retires the one already in
    // the mailbox, so a mail that will not go out must not make one. The
    // caller's answer is the same either way.
    const admission =
      opts.channel === 'email' ? await requireMailBudget(this.mailBudgetService).admit({ to: opts.sendTo, door: opts.door }) : null;
    if (opts.channel === 'email' && !admission) return noteAttempt({ reason: 'mail_budget' });

    // 6-digit code, uniformly random. randomInt is rejection-sampled so no
    // modulo bias. Stored only as a hash.
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
    const record: OtpRecord = {
      codeHash: this.hash(code),
      expiresAt: Date.now() + CODE_TTL_SECONDS * 1000,
    };
    await this.redis.set(
      this.codeKey(opts.subject),
      JSON.stringify(record),
      CODE_TTL_SECONDS,
    );
    // A new code starts with a clean count of attempts.
    await this.redis.del(this.attemptsKey(opts.subject));

    const ttlMinutes = Math.round(CODE_TTL_SECONDS / 60);
    const sent =
      admission
        ? await this.email.sendOtpCode(admission, code, {
            ttlMinutes,
            name: opts.name,
          })
        : await this.sms.send(
            opts.sendTo,
            `Your INITE verification code is ${code}. It expires in ${ttlMinutes} minutes.`,
          );

    if (!sent) {
      // Don't leak delivery failure to the client (enumeration), but record it.
      this.logger.warn(`OTP ${opts.channel} delivery returned false`);
    }
  }

  /**
   * The attempt is counted BEFORE the code is compared, in one atomic
   * increment, so guesses that arrive together are counted one by one and
   * only the first MAX_ATTEMPTS are ever compared. A correct code is then
   * consumed with an atomic read-and-delete: it signs in once. Returns what
   * puts the code back.
   */
  private async verify(subject: string, code: string): Promise<() => Promise<void>> {
    const key = this.codeKey(subject);
    const attempt = await this.redis.incrWithTtl(this.attemptsKey(subject), CODE_TTL_SECONDS);
    if (attempt > MAX_ATTEMPTS) {
      await this.redis.del(key); // burned: a new code must be requested
      throw invalidCode('code_burned');
    }

    const raw = await this.redis.get(key);
    if (!raw) {
      throw invalidCode('code_expired');
    }
    const record: OtpRecord = JSON.parse(raw);

    if (record.expiresAt <= Date.now()) {
      await this.redis.del(key);
      throw invalidCode('code_expired');
    }

    if (!this.timingSafeEqualHex(record.codeHash, this.hash(code))) {
      if (attempt < MAX_ATTEMPTS) throw invalidCode('code_invalid');
      await this.redis.del(key); // the last allowed miss burns the code
      throw refusal(new UnauthorizedException('Too many incorrect attempts. Request a new code.'), 'invalid_code', 'code_burned');
    }
    // Single use: of two requests carrying the right code, one gets it.
    if ((await this.redis.getDel(key)) !== raw) {
      throw invalidCode('code_invalid');
    }
    await this.redis.del(this.attemptsKey(subject));
    // What undoes the use of the code, for a caller that could not act on it.
    return async () => {
      const seconds = Math.ceil((record.expiresAt - Date.now()) / 1000);
      if (seconds > 0) await this.redis.set(key, raw, seconds);
    };
  }

  /** Cooldown (one send / COOLDOWN_SECONDS) + rolling hourly cap per subject. */
  private async enforceRateLimits(subject: string): Promise<void> {
    const fresh = await this.redis.setIfAbsent(
      this.cooldownKey(subject),
      '1',
      COOLDOWN_SECONDS,
    );
    if (!fresh) {
      throw refusal(
        new HttpException('Please wait before requesting another code', HttpStatus.TOO_MANY_REQUESTS),
        'rate_limited',
        'resend_cooldown',
      );
    }

    const countKey = this.countKey(subject);
    const raw = await this.redis.get(countKey);
    const now = Date.now();
    let count = 1;
    let resetAt = now + 3600_000;
    if (raw) {
      const parsed = JSON.parse(raw) as { count: number; resetAt: number };
      if (parsed.resetAt > now) {
        count = parsed.count + 1;
        resetAt = parsed.resetAt;
      }
    }
    if (count > MAX_SENDS_PER_HOUR) {
      throw new HttpException(
        'Too many codes requested. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    await this.redis.set(
      countKey,
      JSON.stringify({ count, resetAt }),
      Math.max(1, Math.ceil((resetAt - now) / 1000)),
    );
  }

  /** Find by email or JIT-create (OTP over email proves email control). */
  private async resolveOrCreateUser(
    email: string,
  ): Promise<{ user: User; isNewUser: boolean }> {
    const existing = await findUserByEmail(this.prisma, email);
    if (existing) {
      // A code mailed to a disabled account signs nobody in.
      assertAccountActive(existing);
      if (!existing.emailVerified) {
        // The code came back from the mailbox: the first proof of this
        // address. What was on the account before it goes (proveEmail).
        await requireAccountState(this.accountState).proveEmail(existing.id, { method: 'email-code' });
        const proven = await this.prisma.user.findUnique({ where: { id: existing.id } });
        return { user: proven ?? existing, isNewUser: false };
      }
      return { user: existing, isNewUser: false };
    }
    // Accounts that have this address in other spellings only: the code
    // signs in to none of them and makes no further one.
    if (await emailTaken(this.prisma, email)) throw invalidCode('address_taken');
    this.signupPolicy.assertEmailAllowed(email, 'email-code');
    await this.signupPolicy.admitProof({ email, door: 'email-code' });
    await this.signupPolicy.countSignup('email-code');
    const created = await this.identityService.createIdentity(email).catch((error: unknown) => {
      // The address is unique: it got an account after the code was mailed.
      if ((error as { code?: unknown })?.code === 'P2002') return null;
      throw error;
    });
    // The code still proves the mailbox: it signs in to that account.
    if (!created) return this.resolveOrCreateUser(email);
    logAccountCreated({ door: 'email-code', userId: created.id, contactProven: true });
    const verified = await this.prisma.user.update({
      where: { id: created.id },
      data: { emailVerified: true },
    });
    return { user: verified, isNewUser: true };
  }

  private hash(code: string): string {
    return crypto.createHash('sha256').update(code).digest('hex');
  }

  private timingSafeEqualHex(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  }

  private codeKey(subject: string): string {
    return `otp:code:${subject}`;
  }
  private attemptsKey(subject: string): string {
    return `otp:attempts:${subject}`;
  }
  private cooldownKey(subject: string): string {
    return `otp:cooldown:${subject}`;
  }
  private countKey(subject: string): string {
    return `otp:count:${subject}`;
  }
}
