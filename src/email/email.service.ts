import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EMAIL_TEMPLATES, type EmailApp } from './email.config';
import { EmailTransport } from './email-transport.service';
import { MailBudgetService, type MailAdmission } from '../common/mail-budget/mail-budget.service';
import { NotMeLinkService } from '../common/mail-budget/not-me-link.service';
import { displayName } from './mail-text';
import * as mails from './notice-mails';

interface Recipient {
  email: string;
  name?: string;
}

/**
 * Per-message email helpers (welcome, magic-link, OTP, security notices…).
 * The SMTP transport + Handlebars engine live in EmailTransport; these methods
 * build the per-template context and delegate the actual send.
 *
 * Two rules hold for every mail (src/common/mail-budget):
 *  - a mail that carries a link or a code is sent only with a MailAdmission,
 *    which the door asked for before it made the link or code; the notices
 *    ask for one here;
 *  - a name is printed only to an address a verified account has, and only
 *    when it does not read as a link (mail-text.ts). Whoever typed a
 *    stranger's address chooses no word of the mail the stranger gets.
 */
@Injectable()
export class EmailService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly configService: ConfigService,
    private readonly transport: EmailTransport,
    private readonly budget: MailBudgetService,
    private readonly notMe: NotMeLinkService,
  ) {}

  /** SMTP reachability probe (used by the health check). */
  testConnection(): Promise<boolean> {
    return this.transport.testConnection();
  }

  private frontend(): string {
    return this.configService.get<string>('FRONTEND_URL', 'http://localhost:3000');
  }

  private app(): EmailApp {
    return {
      name: 'INITE',
      url: this.frontend(),
      supportEmail: this.configService.get<string>('SUPPORT_EMAIL', 'support@example.com'),
    };
  }

  /** The name a mail under this admission may print, or undefined. */
  private nameFor(admission: MailAdmission, name: string | null | undefined): string | undefined {
    return admission.proven ? (displayName(name) ?? undefined) : undefined;
  }

  /**
   * The "this wasn't me" link of a mail to an address nobody has proven. A
   * person with a verified account gets none: their way to stop mail is
   * their account.
   */
  private async notMeUrl(admission: MailAdmission): Promise<string | undefined> {
    if (admission.proven) return undefined;
    return `${this.frontend()}/not-me?token=${await this.notMe.issue(admission.to)}`;
  }

  /**
   * Sent once the address is proven, never before: an address somebody
   * merely typed gets the one mail that asks it to confirm, and nothing else.
   */
  async sendWelcome(user: Recipient): Promise<boolean> {
    const admission = await this.budget.admit({ to: user.email, door: 'welcome' });
    if (!admission?.proven) return false;
    const context = EMAIL_TEMPLATES.welcome.getContext({
      user: { email: admission.to, name: this.nameFor(admission, user.name) },
      app: this.app(),
    });
    return await this.transport.sendTemplatedEmail({
      templateName: 'welcome-layout',
      to: admission.to,
      subject: '[INITE] Welcome — your account has been created',
      context,
    });
  }

  async sendMagicLink(admission: MailAdmission, magicLink: string, name?: string): Promise<boolean> {
    const context = EMAIL_TEMPLATES.magicLink.getContext({
      user: { email: admission.to, name: this.nameFor(admission, name) },
      magicLink,
      app: this.app(),
      notMeUrl: await this.notMeUrl(admission),
    });
    return await this.transport.sendTemplatedEmail({
      templateName: 'magic-link-layout',
      to: admission.to,
      subject: '[INITE] Your sign-in link',
      context,
    });
  }

  /**
   * One-time passcode (OTP) email. Inline HTML rather than a Handlebars layout
   * — the body is a single prominent code, so the template machinery would be
   * overkill. `ttlMinutes` is surfaced so the recipient knows the window.
   */
  async sendOtpCode(
    admission: MailAdmission,
    code: string,
    opts: { ttlMinutes: number; name?: string } = { ttlMinutes: 10 },
  ): Promise<boolean> {
    const mail = mails.otpMail(code, opts.ttlMinutes, {
      name: this.nameFor(admission, opts.name) ?? null,
      notMeUrl: await this.notMeUrl(admission),
    });
    return await this.transport.sendEmail({ to: admission.to, ...mail });
  }

  async sendPasswordReset(admission: MailAdmission, resetUrl: string, name?: string): Promise<boolean> {
    const context = EMAIL_TEMPLATES.passwordReset.getContext({
      user: { email: admission.to, name: this.nameFor(admission, name) },
      resetUrl,
      app: this.app(),
    });
    return await this.transport.sendTemplatedEmail({
      templateName: 'password-reset-layout',
      to: admission.to,
      subject: '[INITE] Reset your password',
      context,
    });
  }

  async sendEmailVerification(admission: MailAdmission, verificationLink: string): Promise<boolean> {
    return await this.transport.sendEmail({
      to: admission.to,
      ...mails.verificationMail(verificationLink, await this.notMeUrl(admission)),
    });
  }

  /** To the new address of a requested change, which nobody has proven yet. */
  async sendEmailChangeVerification(admission: MailAdmission, verificationLink: string): Promise<boolean> {
    return await this.transport.sendEmail({
      to: admission.to,
      ...mails.emailChangeVerificationMail(verificationLink, await this.notMeUrl(admission)),
    });
  }

  /**
   * To a verified owner whose address was typed at sign-up again. Somebody
   * else can cause it, so the mailbox's own wait and daily number hold.
   */
  async sendAlreadyRegistered(email: string): Promise<boolean> {
    const admission = await this.budget.admit({ to: email, door: 'register-existing', limitProven: true });
    if (!admission?.proven) return false;
    return await this.transport.sendEmail({ to: admission.to, ...mails.alreadyRegisteredMail(this.frontend()) });
  }

  /**
   * A notice to the account's own address. The account may never have
   * proven it, so a notice asks the budget like any other mail; to a proven
   * address it is always sent.
   */
  private async notice(user: Recipient, build: (name: string | null) => mails.Mail): Promise<boolean> {
    const admission = await this.budget.admit({ to: user.email, door: 'notice' });
    if (!admission) return false;
    const mail = build(this.nameFor(admission, user.name) ?? null);
    return await this.transport.sendEmail({ to: admission.to, ...mail });
  }

  async sendNewDeviceLogin(user: Recipient, deviceInfo?: string): Promise<boolean> {
    const admission = await this.budget.admit({ to: user.email, door: 'notice' });
    if (!admission) return false;
    const context = EMAIL_TEMPLATES.newDeviceLogin.getContext({
      user: { email: admission.to, name: this.nameFor(admission, user.name) },
      app: this.app(),
      deviceInfo,
    });
    return await this.transport.sendTemplatedEmail({
      templateName: 'new-device-layout',
      to: admission.to,
      subject: '[INITE] Sign-in from new device',
      context,
    });
  }

  /** Security: tell the address being replaced (notice-mails.ts). */
  sendEmailChangeNotice(oldEmail: string, newEmail: string, stage: 'requested' | 'completed'): Promise<boolean> {
    return this.notice({ email: oldEmail }, () => mails.emailChangeNoticeMail(newEmail, stage, this.frontend()));
  }

  /** Security: a passkey was added to or removed from the account. */
  sendPasskeyChanged(user: Recipient, change: 'added' | 'removed'): Promise<boolean> {
    return this.notice(user, (name) => mails.passkeyChangedMail(name, change, this.frontend()));
  }

  /** Security: notify on password change. */
  sendPasswordChanged(user: Recipient): Promise<boolean> {
    return this.notice(user, (name) => mails.passwordChangedMail(name, this.frontend()));
  }

  /**
   * Security: notify after N consecutive failed login attempts but
   * before lockout. Gives the user a chance to react (change a leaked
   * password, enable 2FA) before the next attempt actually succeeds.
   */
  sendFailedLoginThreshold(user: Recipient, attemptCount: number): Promise<boolean> {
    return this.notice(user, (name) => mails.failedLoginThresholdMail(name, attemptCount, this.frontend()));
  }

  /**
   * Security: notify when an account is locked out. The user sees
   * "your account is locked" in the UI, but the email gives them the
   * unlock path (password reset) without contacting support.
   */
  sendAccountLocked(user: Recipient, lockedUntil: Date): Promise<boolean> {
    return this.notice(user, (name) => mails.accountLockedMail(name, lockedUntil, this.frontend()));
  }

  /**
   * Security: notify when the user grants an OAuth client access to
   * their account for the first time.
   */
  sendOAuthConsentGranted(user: Recipient, clientName: string, scopes: string[]): Promise<boolean> {
    return this.notice(user, (name) =>
      mails.consentGrantedMail(name, { clientName, scopes }, this.frontend()),
    );
  }
}
