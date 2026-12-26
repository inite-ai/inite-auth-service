import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis.service';
import { UnverifiedAccountsService } from '../account/unverified-accounts.service';
import { MailSuppressionService } from '../common/mail-budget/mail-suppression.service';
import { NotMeLinkService } from '../common/mail-budget/not-me-link.service';
import { recipientDomain } from '../common/mail-budget/mail-address';
import { IdentityEmailService } from '../identity/identity-email.service';
import { refusal } from '../common/problem/refusal';
import { normaliseEmail } from '../common/email-identity';

/** Stable names of the log lines. */
export const MAIL_NOT_ME_EVENT = 'mail.not_me';
export const MAIL_ALLOWED_AGAIN_EVENT = 'mail.allowed_again';

const NO_PENDING_CHANGE = { pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpires: null } as const;

/**
 * What the person at a mailbox can say about mail they got without asking:
 * "this wasn't me", and later, from the sign-up page, "write to me again".
 */
@Injectable()
export class MailPreferenceService {
  private readonly logger = new Logger(MailPreferenceService.name);

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly links: NotMeLinkService,
    private readonly suppressions: MailSuppressionService,
    private readonly unverified: UnverifiedAccountsService,
    private readonly identityEmail: IdentityEmailService,
  ) {}

  /**
   * The link of a mail came back with "this wasn't me". Everything that
   * was started with the address ends: the account waiting for it (unless
   * an operator disabled it), an e-mail change towards it, sign-in links
   * and the code. The mailbox goes on the list, so no door mails it again.
   * A verified account with this address is left alone and keeps its mail.
   */
  async notMe(token: string): Promise<void> {
    const address = await this.links.redeem(token);
    if (!address) throw refusal(new BadRequestException('This link is no longer valid'), 'invalid_code', 'token_invalid');

    const accountRemoved = await this.unverified.removePending(address);
    // Rows written before addresses were stored in lower case keep the spelling they were asked with.
    const spellings = { in: [address, normaliseEmail(address)] };
    await this.prisma.user.updateMany({ where: { pendingEmail: spellings }, data: NO_PENDING_CHANGE });
    await this.prisma.magicLink.deleteMany({ where: { email: spellings, used: false } });
    await this.redis.del(`otp:code:login:email:${normaliseEmail(address)}`);
    await this.suppressions.suppress(address, { reason: 'not_me', source: 'page' });
    this.logger.log(
      `${MAIL_NOT_ME_EVENT} ${JSON.stringify({ domain: recipientDomain(address), accountRemoved })}`,
    );
  }

  /**
   * From the browser that started a sign-up for the address: let mail
   * through again and send the verification mail. The list lets the page
   * do this once per mailbox (MailSuppressionService.liftFromPage); the
   * mail itself still passes the budget. Says nothing back: whether the
   * address was on the list is not the caller's to learn.
   */
  async allowAgain(signup: { userId: string | null; email: string } | undefined): Promise<void> {
    if (!signup) return;
    if (!(await this.suppressions.liftFromPage(signup.email))) return;
    this.logger.log(`${MAIL_ALLOWED_AGAIN_EVENT} ${JSON.stringify({ domain: recipientDomain(signup.email) })}`);
    if (signup.userId) await this.identityEmail.sendVerificationBestEffort(signup.userId);
  }
}
