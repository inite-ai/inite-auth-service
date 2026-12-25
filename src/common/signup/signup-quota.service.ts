import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { refusal } from '../problem/refusal';
import { RedisService } from '../redis.service';
import { SettingsService } from '../settings/settings.service';
import { settingDef } from '../settings/settings.registry';
import { emitSecurityEvent } from '../../security-events/emit';
import type { EmailDoor } from '../../security-events/catalogue';
import { addressHash } from '../mail-budget/mail-address';
import { domainList, domainOrParentIn, emailDomain } from './disposable-email';
import { MailDomainResolver } from './mail-domain-resolver.service';
import { registrableDomain } from './registrable-domain';

/** Reason codes of the `signup.refused` events written here. */
export const MAIL_DOMAIN_UNREACHABLE_REASON = 'mail_domain_unreachable';
export const VERIFIED_DOMAIN_LIMIT_REASON = 'verified_domain_limit';
export const VERIFIED_MX_LIMIT_REASON = 'verified_mx_limit';

const DAY_MS = 24 * 60 * 60 * 1000;
const KEY = {
  domain: (domain: string) => `signup:verified:dom:${domain}`,
  mx: (host: string) => `signup:verified:mx:${host}`,
};

/** Which limit a proof ran into, as the security event says it. */
interface OverLimit {
  reason: string;
  details: Record<string, string | number>;
}

/** The one answer a proof over a limit gets: nothing about which limit, or whose domain. */
function tryLater(): HttpException {
  return refusal(
    new HttpException(
      { statusCode: 429, error: 'try_later', message: 'This cannot be completed right now. Try again later.' },
      HttpStatus.TOO_MANY_REQUESTS,
    ),
    'signup_limited',
  );
}

/**
 * What a mail domain may do at sign-up, beyond the disposable-mail list.
 *
 * A domain that cannot receive mail gets no sign-up: the verification could
 * never arrive. And new accounts whose address was PROVEN are counted per
 * domain and per mail host over a rolling 24 hours. That count is taken at
 * the moment of proof, so only somebody who reads a mailbox at the domain
 * can use it up: an outsider cannot spend a domain's allowance by typing its
 * addresses into a sign-up form. Shared mailbox providers and shared mail
 * hosts are exempt (runtime lists), as is anybody an organisation already
 * vouches for.
 *
 * The counts are sliding windows in Redis, one member per address, so an
 * address proven twice is counted once and nothing has to be released.
 */
@Injectable()
export class SignupQuotaService {
  private readonly logger = new Logger(SignupQuotaService.name);

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly settings: SettingsService,
    private readonly redis: RedisService,
    private readonly resolver: MailDomainResolver,
    private readonly prisma: PrismaService,
  ) {}

  /** Whether the address is at a shared mailbox provider (SIGNUP_SHARED_MAIL_DOMAINS). */
  isSharedMailDomain(email: string): boolean {
    const domain = emailDomain(email);
    return !!domain && domainOrParentIn(domain, this.list('SIGNUP_SHARED_MAIL_DOMAINS'));
  }

  /**
   * False when the address's domain has no MX and no address record: no
   * mail can reach it. A lookup that did not answer says nothing, and the
   * address is let through.
   */
  async canReceiveMail(email: string, door: EmailDoor): Promise<boolean> {
    const domain = emailDomain(email);
    if (!domain || !this.settings.flag('SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED')) return true;
    if (this.isSharedMailDomain(email)) return true;
    const route = await this.resolver.route(domain);
    if (route.kind !== 'none') return true;
    this.refused(door, MAIL_DOMAIN_UNREACHABLE_REASON, { emailDomain: domain });
    return false;
  }

  /**
   * Count one new account whose address is about to be proven; 429 when its
   * domain or its mail host has had its share of the last 24 hours. Called
   * before the link, code or token is used up, so the proof can be repeated
   * later with the same one. `userId` is the account when it already exists.
   */
  async admitProof(proof: { email: string; door: EmailDoor; userId?: string }): Promise<void> {
    const full = emailDomain(proof.email);
    if (!full || this.isSharedMailDomain(proof.email)) return;
    const perDomain = this.wholeNumber('SIGNUP_VERIFIED_PER_DOMAIN_DAILY_LIMIT');
    const perMx = this.wholeNumber('SIGNUP_VERIFIED_PER_MX_DAILY_LIMIT');
    if (perDomain === 0 && perMx === 0) return;
    if (await this.vouchedFor(proof)) return;

    const domain = registrableDomain(full);
    const over = await this.counted(async (): Promise<OverLimit | null> => {
      const taken = await this.take({ key: KEY.domain(domain), limit: perDomain }, proof.email, []);
      if (!taken) return { reason: VERIFIED_DOMAIN_LIMIT_REASON, details: { emailDomain: domain, limit: perDomain } };
      const mxHost = perMx > 0 ? await this.countedMailHost(full) : null;
      if (!mxHost || (await this.take({ key: KEY.mx(mxHost), limit: perMx }, proof.email, taken))) return null;
      return { reason: VERIFIED_MX_LIMIT_REASON, details: { emailDomain: domain, mxHost, limit: perMx } };
    });
    if (!over) return;
    this.refused(proof.door, over.reason, over.details);
    throw tryLater();
  }

  /**
   * Add the address to one window. Returns the windows it is now in, or
   * null when this one was full: it is then taken back out of all of them.
   * A limit of 0 counts nothing.
   */
  private async take(
    window: { key: string; limit: number },
    email: string,
    held: string[],
  ): Promise<string[] | null> {
    if (window.limit === 0) return held;
    const member = addressHash(email);
    const count = await this.redis.slidingAdd(window.key, member, { nowMs: Date.now(), windowMs: DAY_MS });
    if (count <= window.limit) return [...held, window.key];
    for (const key of [...held, window.key]) await this.redis.slidingRemove(key, member);
    return null;
  }

  /**
   * Without the counters nothing bounds this account: like every other
   * sign-up limit, it is not created while nothing is counted.
   */
  private async counted<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error: unknown) {
      this.logger.error(`sign-up quota unavailable: ${error instanceof Error ? error.message : 'unknown error'}`);
      throw new HttpException('Service temporarily unavailable. Try again later.', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  /** The mail host the domain is counted under, or null when none is: not looked up, not found, or shared. */
  private async countedMailHost(domain: string): Promise<string | null> {
    if (!this.settings.flag('SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED')) return null;
    const host = MailDomainResolver.hostKey(await this.resolver.route(domain));
    if (!host || domainOrParentIn(host, this.list('SIGNUP_SHARED_MX_HOSTS'))) return null;
    return host;
  }

  /**
   * An organisation already answers for this person: the address has an
   * invitation waiting, or the account is a member of one (provisioned or
   * added by its administrators). Their first proof is not a stranger's.
   */
  private async vouchedFor(proof: { email: string; userId?: string }): Promise<boolean> {
    const invited = await this.prisma.orgInvite.count({
      where: {
        email: proof.email.trim().toLowerCase(),
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (invited > 0) return true;
    if (!proof.userId) return false;
    return (await this.prisma.membership.count({ where: { userId: proof.userId } })) > 0;
  }

  private refused(door: EmailDoor, reason: string, details: Record<string, string | number>): void {
    emitSecurityEvent({ event: 'signup.refused', door, reason, details });
  }

  private list(key: string): Set<string> {
    return domainList(this.settings.value(key, settingDef(key)?.default));
  }

  /** A value that is not a whole number falls back to the default. */
  private wholeNumber(key: string): number {
    const raw = this.settings.value(key).trim();
    return /^\d+$/.test(raw) ? Number(raw) : Number(settingDef(key)?.default ?? 0);
  }
}
