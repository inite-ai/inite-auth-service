import { Injectable, Logger, NotFoundException, BadRequestException, Optional, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { IdentityService } from './identity.service';
import { AccountStateService } from '../account/account-state.service';
import { UnverifiedAccountsService } from '../account/unverified-accounts.service';
import { mailedTokenHash } from './pending-email-change';
import { MailBudgetService, type MailAdmission, type MailDoor } from '../common/mail-budget/mail-budget.service';
import { ACCOUNT_STATE_SELECT, isAccountDisabled } from '../account/account-state';
import { SignupPolicyService } from '../common/signup/signup-policy.service';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { EmailCodeLimitsService } from './email-code-limits.service';
import { emitSecurityEvent } from '../security-events/emit';
import { refusal } from '../common/problem/refusal';
import { noteAttempt } from '../security-events/attempt';
import { emailTaken, emailToStore, findUserByEmail, normaliseEmail } from '../common/email-identity';

const NO_PENDING_CHANGE = {
  pendingEmail: null,
  pendingEmailTokenHash: null,
  pendingEmailExpires: null,
} as const;

/** What the browser presenting a verification link is known by. */
export interface VerifyingBrowser {
  /** The account whose sign-up this browser sent, when it chose the password. */
  ownSignupUserId?: string;
  /** The account signed in to this browser, if any. */
  sessionUserId?: string;
}

export interface EmailVerified {
  success: boolean;
  message: string;
  /** False when the confirmation came from another browser than the sign-up: the password is gone. */
  credentialsKept: boolean;
  /** With `credentialsKept` false: sets the new password at POST /auth/password/reset. */
  followUpToken?: string;
}

interface PendingChange {
  id: string;
  email: string | null;
  pendingEmail: string;
  pendingEmailExpires: Date | null;
}

@Injectable()
export class IdentityEmailService {
  private readonly logger = new Logger(IdentityEmailService.name);

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly configService: ConfigService,
    private readonly identityService: IdentityService,
    private readonly accountState: AccountStateService,
    private readonly signupPolicy: SignupPolicyService,
    private readonly mailBudget: MailBudgetService,
    private readonly limits: EmailCodeLimitsService,
    @Optional() private readonly unverified?: UnverifiedAccountsService,
  ) {}

  /**
   * Request an e-mail change. The new address gets the link that completes
   * it; the current address is told, so a change its owner did not ask for
   * is seen while it can still be stopped. A disposable-mail address is
   * refused as it is at sign-up, before anything is written or mailed: an
   * account that exists (one with no address included) does not take an
   * address no new account could be created on. An account asks a limited
   * number of times a day, and a new request replaces the one before it:
   * the earlier link stops working.
   *
   * The answer never says whether another account has the address: the
   * request is counted, the address is shown as pending and the current
   * address is told, exactly as for a free one. No link is made; a verified
   * owner is told by mail that somebody typed their address, and the reason
   * is noted for the security event.
   */
  async requestEmailChange(userId: string, newEmail: string, password: string): Promise<void> {
    const user = await this.changeRequester(userId, password);

    await this.signupPolicy.assertMayRegister(newEmail, 'email-change');
    // Counted before the address is looked up: the daily number bounds how
    // many addresses one account can ask about.
    await this.limits.countChangeRequest(userId);

    const { taken, tellOwner } = await this.holderOf(newEmail);
    if (taken) noteAttempt({ reason: 'address_taken' });
    if (!user.email) {
      // An account with no address yet is answered as at its own step
      // (email-attach.service.ts): not told whose the address is.
      if (taken) return;
      await this.unverified?.displaceForAttach(userId, newEmail);
    }

    // The new address is nobody's proven one yet: its mail is counted with
    // the rest of the mail to unproven addresses. No link is made for an
    // address another account has, or over the budget.
    const admission = taken ? null : await this.mailBudget.admit({ to: newEmail, door: 'email-change' });
    if (!admission && !user.email) return;

    const token = await this.parkChange(userId, newEmail, !!admission);
    const link = admission && token ? { admission, token } : null;
    // Not waited for: how long the mail server takes, and which mail it is
    // sent, must not tell a free address from a taken one.
    void this.mailChangeRequest({ oldEmail: user.email, newEmail, link, tellOwner });
  }

  /**
   * Whether another account has the address, in any letter case, and whether
   * that account is one to tell by mail: verified and not disabled.
   */
  private async holderOf(newEmail: string): Promise<{ taken: boolean; tellOwner: boolean }> {
    if (!(await emailTaken(this.prisma, newEmail))) return { taken: false, tellOwner: false };
    const owner = await findUserByEmail(this.prisma, newEmail, {
      select: { emailVerified: true, ...ACCOUNT_STATE_SELECT },
    });
    return { taken: true, tellOwner: !!owner?.emailVerified && !isAccountDisabled(owner) };
  }

  /** The account asking for a change, once its password (when it has one) is confirmed. */
  private async changeRequester(userId: string, password: string): Promise<{ id: string; email: string | null }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, passwordHash: true },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (user.passwordHash) {
      const isValid = await bcrypt.compare(password, user.passwordHash);
      if (!isValid) {
        throw refusal(new UnauthorizedException('Invalid password'), 'bad_credentials');
      }
    }
    return user;
  }

  /**
   * Park the change in columns of their own, with only the hash of the
   * token: nothing the account can read back completes it
   * (pending-email-change.ts). The address is parked whether or not a link
   * is made, so the account reads the same pending change in every case;
   * without a hash nothing completes it. Returns the token to mail, if any.
   */
  private async parkChange(userId: string, newEmail: string, withLink: boolean): Promise<string | null> {
    const token = withLink ? crypto.randomBytes(32).toString('hex') : null;
    const expires = new Date();
    expires.setHours(expires.getHours() + 24);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        pendingEmail: normaliseEmail(newEmail),
        pendingEmailTokenHash: token ? mailedTokenHash(token) : null,
        pendingEmailExpires: expires,
      },
    });
    if (!token) return null;
    await this.limits.codeIssued(userId);
    emitSecurityEvent({
      event: 'email.change_requested',
      subjectUserId: userId,
      actor: { kind: 'person', userId },
    });
    return token;
  }

  /**
   * The mails of a change request: the link to the new address, or, when a
   * verified account has that address, the mail a sign-up with it sends its
   * owner (email-attach.service.ts); then the notice to the address being
   * replaced. A failed send is logged and changes nothing.
   */
  private async mailChangeRequest(request: {
    oldEmail: string | null;
    newEmail: string;
    link: { admission: MailAdmission; token: string } | null;
    tellOwner: boolean;
  }): Promise<void> {
    try {
      if (request.link) {
        const rpOrigin = this.configService.get('RP_ORIGIN') || 'http://localhost:3000';
        const url = `${rpOrigin}/verify-email?token=${request.link.token}&type=change`;
        await this.emailService.sendEmailChangeVerification(request.link.admission, url);
      } else if (request.tellOwner) await this.emailService.sendAlreadyRegistered(request.newEmail);
    } catch (error: unknown) {
      this.logger.error(`E-mail change mail not sent: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    await this.noticeBestEffort(request.oldEmail, request.newEmail, 'requested');
  }

  /** The mail to the address being replaced. A failed send never fails the change. */
  private async noticeBestEffort(
    oldEmail: string | null,
    newEmail: string,
    stage: 'requested' | 'completed',
  ): Promise<void> {
    if (!oldEmail) return;
    try {
      await this.emailService.sendEmailChangeNotice(oldEmail, newEmail, stage);
    } catch (error: unknown) {
      this.logger.error(`E-mail change notice not sent: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }

  /**
   * Drop a pending email change without completing it.
   *
   * Needed because the request is otherwise irrevocable for 24h: a user who
   * typos the address has no way back and no way to start a fresh request
   * for the correct one until the old token lapses.
   */
  async cancelEmailChange(userId: string): Promise<void> {
    const { count } = await this.prisma.user.updateMany({
      where: { id: userId, pendingEmail: { not: null } },
      data: NO_PENDING_CHANGE,
    });
    if (count === 0) {
      throw new BadRequestException('No pending email change');
    }
  }

  /**
   * Send the verification link: after a password sign-up (`register`) and
   * when the account asks again. Counted against the budget for mail to
   * unproven addresses before a new link is made, since a new link retires
   * the one already in the mailbox; over the budget nothing changes and the
   * caller is answered as usual.
   */
  async resendEmailVerification(userId: string, door: MailDoor = 'resend-verification'): Promise<void> {
    const user = await this.identityService.getIdentityById(userId);

    if (user.emailVerified) {
      throw new BadRequestException('Email is already verified');
    }
    // An account with an unverified email necessarily has an email on file.
    const admission = await this.mailBudget.admit({ to: user.email!, door });
    if (!admission) return;

    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date();
    expires.setHours(expires.getHours() + 24);

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        // Only the hash is stored; the token is in the mail and nowhere else.
        emailVerificationToken: mailedTokenHash(token),
        emailVerificationExpires: expires,
      },
    });

    await this.limits.codeIssued(userId);

    const rpOrigin = this.configService.get('RP_ORIGIN') || 'http://localhost:3000';
    const verificationLink = `${rpOrigin}/verify-email?token=${token}`;
    await this.emailService.sendEmailVerification(admission, verificationLink);
  }

  /**
   * The link a password sign-up needs before it is issued any token
   * (verified-email.ts), and the only mail a sign-up sends. Best effort: a
   * failed send never fails the sign-up, and the account page sends it again.
   */
  async sendVerificationBestEffort(userId: string): Promise<void> {
    try {
      // An unverified sign-up already waiting at this domain makes room: a
      // domain is never closed by an address somebody parked on it.
      await this.unverified?.displaceForSignup(userId);
      await this.resendEmailVerification(userId, 'register');
    } catch (error: unknown) {
      this.logger.error(`Verification mail not sent: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }

  /**
   * Verify email with token. Both kinds of link are looked up by the hash of
   * the mailed token, and used by an UPDATE conditional on that hash: of
   * requests carrying the same token, one uses it. A token that matches
   * nothing is counted against the signed-in account, if there is one
   * (`sessionUserId`; email-code-limits.service.ts).
   *
   * For a sign-up, who presents the link decides what survives it.
   * Anybody can register somebody else's address with a password of their
   * own choosing and wait for the owner to confirm. So the password is kept
   * only when the browser confirming is the one that chose it
   * (`ownSignupUserId`, from its session). From any other browser the
   * confirmation is treated as the first proof of the address
   * (AccountStateService.proveEmail): password, sessions, tokens and
   * everything else put on the account before go, the name included, and
   * the answer carries a one-time token to set a new password with.
   */
  async verifyEmail(token: string, by: VerifyingBrowser = {}): Promise<EmailVerified> {
    const { sessionUserId } = by;
    const tokenHash = mailedTokenHash(token);
    const user = await this.prisma.user.findFirst({
      where: { emailVerificationToken: tokenHash },
      select: { id: true, email: true, name: true, emailVerificationExpires: true },
    });

    if (user) {
      noteAttempt({ userId: user.id, email: user.email });
      if (user.emailVerificationExpires && user.emailVerificationExpires < new Date()) {
        throw refusal(new BadRequestException('Verification link has expired'), 'invalid_code', 'token_expired');
      }
      // Before the link is used: over the domain's share of new verified
      // accounts it answers 429 and works again later.
      const kept = by.ownSignupUserId === user.id;
      // The other browser's proof is counted in proveEmail; this one here.
      if (kept && user.email) await this.signupPolicy.admitProof({ email: user.email, door: 'password', userId: user.id });
      const followUpToken = kept
        ? await this.confirmOwnSignup(user.id, tokenHash)
        : await this.confirmFromElsewhere(user.id);
      await this.verified(user.id, 'signup');
      await this.welcomeBestEffort({ email: user.email, name: kept ? user.name : null });
      return {
        success: true,
        message: 'Email verified successfully',
        credentialsKept: kept,
        ...(followUpToken ? { followUpToken } : {}),
      };
    }

    const changing = await this.prisma.user.findUnique({
      where: { pendingEmailTokenHash: tokenHash },
      select: { id: true, email: true, pendingEmail: true, pendingEmailExpires: true },
    });
    if (changing?.pendingEmail) {
      noteAttempt({ userId: changing.id, email: changing.pendingEmail });
      return await this.completeEmailChange({ ...changing, pendingEmail: changing.pendingEmail, sessionUserId }, tokenHash);
    }

    await this.limits.wrongCode(sessionUserId);
    throw refusal(new BadRequestException('Invalid verification token'), 'invalid_code', 'token_invalid');
  }

  /** The browser that chose the password confirms: the account stays as it is. One link, one use. */
  private async confirmOwnSignup(userId: string, tokenHash: string): Promise<null> {
    const { count } = await this.prisma.user.updateMany({
      where: { id: userId, emailVerificationToken: tokenHash },
      data: { emailVerified: true, emailVerificationToken: null, emailVerificationExpires: null },
    });
    if (count !== 1) throw refusal(new BadRequestException('Invalid verification token'), 'invalid_code', 'token_invalid');
    return null;
  }

  /**
   * Any other browser confirms: whoever it is reads the mailbox, and that
   * is all that is known. What was on the account does not survive, and
   * the token returned sets its new password (the reset path, one hour).
   */
  private async confirmFromElsewhere(userId: string): Promise<string> {
    const first = await this.accountState.proveEmail(userId, { method: 'email-verification' });
    if (!first) throw refusal(new BadRequestException('Invalid verification token'), 'invalid_code', 'token_invalid');
    const token = crypto.randomBytes(32).toString('base64url');
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        // Typed by whoever registered the address, like the password.
        name: null,
        passwordResetToken: mailedTokenHash(token),
        passwordResetExpires: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    return token;
  }

  /** The welcome mail, once the address is proven. A failed send never fails the verification. */
  private async welcomeBestEffort(user: { email: string | null; name: string | null }): Promise<void> {
    if (!user.email) return;
    try {
      await this.emailService.sendWelcome({ email: user.email, name: user.name ?? undefined });
    } catch (error: unknown) {
      this.logger.error(`Welcome mail not sent: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }

  private async verified(userId: string, kind: 'signup' | 'change'): Promise<void> {
    await this.limits.codeIssued(userId);
    emitSecurityEvent({ event: 'email.verified', subjectUserId: userId, details: { kind } });
  }

  /**
   * A link that changes an account's address, or adds one to an account
   * that has none (email-attach.service.ts), completes only in a browser
   * signed in to that account. Anybody can ask for such a link to an address
   * that is not theirs and wait for the person at the mailbox to follow it:
   * the one who reads the mail and the one who holds the account must be the
   * same person. From any other browser nothing happens and the link keeps
   * working; a real link in the wrong browser is nobody's wrong code.
   */
  private requireOwnSession(change: { id: string }, sessionUserId: string | undefined): void {
    if (sessionUserId === change.id) return;
    throw refusal(
      new UnauthorizedException('Open this link in the browser where you are signed in to the account'),
      'unauthenticated',
      'session_required',
    );
  }

  private async completeEmailChange(
    user: PendingChange & { sessionUserId?: string },
    tokenHash: string,
  ): Promise<EmailVerified> {
    if (!user.pendingEmailExpires || user.pendingEmailExpires < new Date()) {
      throw refusal(new BadRequestException('Verification link has expired'), 'invalid_code', 'token_expired');
    }
    this.requireOwnSession(user, user.sessionUserId);
    // A first address is the first proof of a new account's address: the
    // domain's and the mail host's share is asked before the link is used
    // (429, and the link works again later).
    if (user.email === null) {
      await this.signupPolicy.admitProof({ email: user.pendingEmail, door: 'email-change', userId: user.id });
    }
    // Asked again here: a change requested before the address was on the
    // list (or before the rule covered this path) does not complete.
    this.signupPolicy.assertEmailAllowed(user.pendingEmail, 'email-change');
    try {
      // Conditional on the hash, so a link completes one change once; the
      // unique index on `email` refuses an address registered in between.
      const email = await emailToStore(this.prisma, user.pendingEmail, user);
      const { count } = await this.prisma.user.updateMany({
        where: { id: user.id, pendingEmailTokenHash: tokenHash },
        data: {
          email,
          emailVerified: true,
          ...NO_PENDING_CHANGE,
          // A reset link mailed to the old address dies with it.
          passwordResetToken: null,
          passwordResetExpires: null,
        },
      });
      if (count !== 1) throw refusal(new BadRequestException('Invalid verification token'), 'invalid_code', 'token_invalid');
    } catch (error: unknown) {
      if ((error as { code?: unknown })?.code === 'P2002') {
        throw refusal(new BadRequestException('Email is already in use'), 'conflict', 'address_taken');
      }
      throw error;
    }
    // The account now answers to another address: everything signed in
    // before the change is signed out, and the old address is told. A first
    // address was confirmed from the account's own session, which stays.
    if (user.email !== null) await this.accountState.endSessions(user.id);
    await this.verified(user.id, 'change');
    await this.noticeBestEffort(user.email, user.pendingEmail, 'completed');
    return { success: true, message: 'Email changed successfully', credentialsKept: true };
  }
}
