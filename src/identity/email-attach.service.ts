import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { SettingsService } from '../common/settings/settings.service';
import { SignupPolicyService } from '../common/signup/signup-policy.service';
import { MailBudgetService } from '../common/mail-budget/mail-budget.service';
import { UnverifiedAccountsService } from '../account/unverified-accounts.service';
import { ACCOUNT_STATE_SELECT, isAccountDisabled } from '../account/account-state';
import { heldWithoutEmail } from '../auth/email-required';
import { emitSecurityEvent } from '../security-events/emit';
import { EmailCodeLimitsService } from './email-code-limits.service';
import { mailedTokenHash } from './pending-email-change';
import { refusal } from '../common/problem/refusal';
import { findUserByEmail, normaliseEmail } from '../common/email-identity';

const LINK_HOURS = 24;

/** What the hosted pages need to decide whether to show the step. */
export interface EmailAttachStatus {
  /** The account is held until it adds and verifies an address (email-required.ts). */
  required: boolean;
  /** The address a link was last mailed to, when one is waiting. The account's own input. */
  pendingEmail: string | null;
}

/**
 * Adding an address to an account that has none (first sign-in by wallet or
 * Telegram). The address answers to every rule a password sign-up does, in
 * the same order: the disposable-mail list and blocked domains, whether mail
 * can reach it, the per-domain room for requests nobody has confirmed, and
 * the budget for mail to unproven addresses. The link completes it
 * (IdentityEmailService.verifyEmail), where the per-domain and per-mail-host
 * share of new verified accounts is asked.
 *
 * The answer never says whether another account has the address. Nothing is
 * merged: the owner of a verified one is told by mail that they have an
 * account, as when the address is typed at sign-up, and signs in to it.
 */
@Injectable()
export class EmailAttachService {
  private readonly logger = new Logger(EmailAttachService.name);

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly configService: ConfigService,
    private readonly settings: SettingsService,
    private readonly signupPolicy: SignupPolicyService,
    private readonly mailBudget: MailBudgetService,
    private readonly limits: EmailCodeLimitsService,
    @Optional() private readonly unverified?: UnverifiedAccountsService,
  ) {}

  async status(userId: string): Promise<EmailAttachStatus> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        createdAt: true,
        pendingEmail: true,
        pendingEmailExpires: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');
    const waiting =
      !user.email && !!user.pendingEmailExpires && user.pendingEmailExpires > new Date();
    return {
      required: await heldWithoutEmail(this.prisma, this.settings, user),
      pendingEmail: waiting ? user.pendingEmail : null,
    };
  }

  /**
   * Mail the link. Refused, with the answer a sign-up gets, for an address
   * no account may be created on; otherwise the caller is answered the same
   * whether a link was sent, the budget was spent or the address is taken.
   */
  async request(userId: string, email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true },
    });
    if (!user) throw new NotFoundException('User not found');
    if (user.email) {
      throw refusal(new BadRequestException('This account already has an e-mail address'), 'conflict');
    }

    await this.signupPolicy.assertMayRegister(email, 'email-change');
    await this.limits.countChangeRequest(userId);

    const taken = await findUserByEmail(this.prisma, email, {
      select: { emailVerified: true, ...ACCOUNT_STATE_SELECT },
    });
    if (taken) {
      if (taken.emailVerified && !isAccountDisabled(taken)) await this.tellOwner(email);
      return;
    }

    // A request already waiting at this domain makes room, as a sign-up does.
    await this.unverified?.displaceForAttach(userId, email);
    const admission = await this.mailBudget.admit({ to: email, door: 'email-change' });
    if (!admission) return;

    const token = crypto.randomBytes(32).toString('hex');
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        pendingEmail: normaliseEmail(email),
        pendingEmailTokenHash: mailedTokenHash(token),
        pendingEmailExpires: new Date(Date.now() + LINK_HOURS * 60 * 60 * 1000),
      },
    });
    await this.limits.codeIssued(userId);
    emitSecurityEvent({
      event: 'email.change_requested',
      subjectUserId: userId,
      actor: { kind: 'person', userId },
      details: { kind: 'attach' },
    });

    const rpOrigin = this.configService.get<string>('RP_ORIGIN') || 'http://localhost:3000';
    await this.emailService.sendEmailChangeVerification(
      admission,
      `${rpOrigin}/verify-email?token=${token}&type=attach`,
    );
  }

  /** The mail a verified owner gets when their address is typed at sign-up. A failed send changes nothing. */
  private async tellOwner(email: string): Promise<void> {
    try {
      await this.emailService.sendAlreadyRegistered(email);
    } catch (error: unknown) {
      this.logger.error(
        `Notice not sent: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}
