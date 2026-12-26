import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis.service';
import { SettingsService } from '../settings/settings.service';
import { settingDef } from '../settings/settings.registry';
import { addressHash, recipientDomain } from './mail-address';
import { MailSuppressionService } from './mail-suppression.service';
import { findUserByEmail } from '../email-identity';

/** Every place a mail can be asked for. */
export type MailDoor =
  | 'register'
  | 'register-existing'
  | 'resend-verification'
  | 'magic-link'
  | 'email-code'
  | 'mfa-code'
  | 'email-change'
  | 'password-reset'
  | 'notice'
  | 'welcome';

/**
 * Leave to send one mail. EmailService takes one for every mail that carries
 * a link or a code, so a door cannot send without having asked here first.
 */
export interface MailAdmission {
  readonly to: string;
  readonly door: MailDoor;
  /** A verified account has this address: the mail was not counted. */
  readonly proven: boolean;
}

/** Stable names of the log lines; alerts are built on them. */
export const MAIL_BUDGET_EXHAUSTED_EVENT = 'mail.unproven.budget_exhausted';
export const MAIL_RECIPIENT_LIMITED_EVENT = 'mail.unproven.recipient_limited';
export const MAIL_SUPPRESSED_EVENT = 'mail.unproven.suppressed';

const HOUR = 3600;
const DAY = 86400;
const KEY = {
  hour: 'mail:unproven:h',
  day: 'mail:unproven:d',
  domain: (domain: string) => `mail:unproven:dom:${domain}`,
  cooldown: (hash: string) => `mail:unproven:rcpt:cd:${hash}`,
  recipientDay: (hash: string) => `mail:unproven:rcpt:d:${hash}`,
};

interface Limits {
  hourly: number;
  daily: number;
  perDomain: number;
  cooldownSeconds: number;
  perRecipient: number;
}

/**
 * The budget for mail to addresses nobody has proven.
 *
 * Anybody can type somebody else's address into a sign-up, a sign-in link
 * or a code request, and the person behind it then gets mail they did not
 * ask for. What bounds that is counted here, per mail and at the moment of
 * sending, for every door together: a ceiling per hour and per day, a
 * ceiling per recipient domain, and per mailbox a wait between mails and a
 * number per day. The limits are runtime settings (Admin → Settings),
 * read on every call; 0 turns one off.
 *
 * Mail to an address a verified account has is not counted: that person
 * asked for an account here.
 *
 * A refusal is silent by design. The door answers as it does on success, so
 * the answer says neither whether an address has an account nor whether a
 * limit was reached; the log line says which door and which recipient
 * domain, never the address.
 */
@Injectable()
export class MailBudgetService {
  private readonly logger = new Logger(MailBudgetService.name);

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly settings: SettingsService,
    private readonly suppressions: MailSuppressionService,
  ) {}

  /**
   * Ask before a link or code is made, and send only with what comes back.
   * `null` means: send nothing, change nothing, answer as usual. Asking
   * first matters because making a new link or code retires the one already
   * in the mailbox.
   */
  async admit(request: { to: string; door: MailDoor; limitProven?: boolean }): Promise<MailAdmission | null> {
    const to = request.to.trim();
    const door = request.door;
    try {
      if (await this.isProven(to)) {
        // `limitProven`: a mail somebody else can cause to a person with an
        // account (the "you already have an account" note). The mailbox's
        // own wait and daily number hold for it; the ceilings do not.
        const held = request.limitProven ? await this.mailboxLimit(this.limits(), addressHash(to)) : null;
        if (held) return this.refuse(MAIL_RECIPIENT_LIMITED_EVENT, { door, domain: recipientDomain(to), limit: held });
        return { to, door, proven: true };
      }
      // The person at this mailbox said the mail was not theirs.
      if (await this.suppressions.isSuppressed(to)) {
        return this.refuse(MAIL_SUPPRESSED_EVENT, { door, domain: recipientDomain(to), limit: 'suppressed' });
      }
      return (await this.spend(to, door)) ? { to, door, proven: false } : null;
    } catch (error: unknown) {
      // Without the counters nothing bounds this mail: it is not sent.
      this.logger.error(
        `mail budget unavailable, nothing sent: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return null;
    }
  }

  /** Whether a verified account has this address, in whatever case. */
  async isProven(address: string): Promise<boolean> {
    const owner = await findUserByEmail(this.prisma, address, { select: { emailVerified: true } });
    return owner?.emailVerified === true;
  }

  private async spend(to: string, door: MailDoor): Promise<boolean> {
    const limits = this.limits();
    const domain = recipientDomain(to);
    const hash = addressHash(to);

    // Read first: a request that a ceiling refuses must not use up the
    // recipient's own allowance, nor push a counter further past its limit.
    const exhausted = await this.exhaustedCeiling(limits, domain);
    if (exhausted) return !!this.refuse(MAIL_BUDGET_EXHAUSTED_EVENT, { door, domain, limit: exhausted });

    const held = await this.mailboxLimit(limits, hash);
    if (held) return !!this.refuse(MAIL_RECIPIENT_LIMITED_EVENT, { door, domain, limit: held });

    // Counted for real. Requests that arrive together can each have read a
    // counter below its limit; the count that comes back settles it.
    const count = (key: string, limit: number, ttl: number) =>
      limit > 0 ? this.redis.incrWithTtl(key, ttl) : Promise.resolve(0);
    const over =
      ((await count(KEY.domain(domain), limits.perDomain, HOUR)) > limits.perDomain && 'domain') ||
      ((await count(KEY.hour, limits.hourly, HOUR)) > limits.hourly && 'hourly') ||
      ((await count(KEY.day, limits.daily, DAY)) > limits.daily && 'daily');
    if (over) return !!this.refuse(MAIL_BUDGET_EXHAUSTED_EVENT, { door, domain, limit: over });
    return true;
  }

  /** The wait between two mails to one mailbox, then its number for the day. */
  private async mailboxLimit(limits: Limits, hash: string): Promise<'cooldown' | 'daily' | null> {
    if (
      limits.cooldownSeconds > 0 &&
      !(await this.redis.setIfAbsent(KEY.cooldown(hash), '1', limits.cooldownSeconds))
    ) {
      return 'cooldown';
    }
    if (limits.perRecipient > 0 && (await this.redis.incrWithTtl(KEY.recipientDay(hash), DAY)) > limits.perRecipient) {
      return 'daily';
    }
    return null;
  }

  private async exhaustedCeiling(limits: Limits, domain: string): Promise<string | null> {
    const at = async (key: string) => Number((await this.redis.get(key)) ?? 0);
    if (limits.perDomain > 0 && (await at(KEY.domain(domain))) >= limits.perDomain) return 'domain';
    if (limits.hourly > 0 && (await at(KEY.hour)) >= limits.hourly) return 'hourly';
    if (limits.daily > 0 && (await at(KEY.day)) >= limits.daily) return 'daily';
    return null;
  }

  private refuse(event: string, fields: { door: MailDoor; domain: string; limit: string }): null {
    this.logger.warn(`${event} ${JSON.stringify(fields)}`);
    return null;
  }

  private limits(): Limits {
    return {
      hourly: this.wholeNumber('MAIL_UNPROVEN_HOURLY_LIMIT'),
      daily: this.wholeNumber('MAIL_UNPROVEN_DAILY_LIMIT'),
      perDomain: this.wholeNumber('MAIL_UNPROVEN_PER_DOMAIN_HOURLY_LIMIT'),
      cooldownSeconds: this.wholeNumber('MAIL_PER_RECIPIENT_COOLDOWN_SECONDS'),
      perRecipient: this.wholeNumber('MAIL_PER_RECIPIENT_DAILY_LIMIT'),
    };
  }

  /** A value that is not a whole number falls back to the default. */
  private wholeNumber(key: string): number {
    const fallback = Number(settingDef(key)?.default ?? 0);
    const raw = this.settings.value(key).trim();
    return /^\d+$/.test(raw) ? Number(raw) : fallback;
  }
}

/**
 * The budget is injected as optional where unit fixtures build a sign-in
 * service by hand; a path that sends mail fails rather than sending uncounted.
 */
export function requireMailBudget(service: MailBudgetService | undefined): MailBudgetService {
  if (!service) throw new Error('MailBudgetService is required on this path');
  return service;
}
