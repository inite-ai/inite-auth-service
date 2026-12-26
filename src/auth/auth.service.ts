import { Injectable, BadRequestException, Optional, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { Prisma, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OAuthParamsDto } from '../common/dto/oauth-params.dto';
import { IdentityService } from '../identity/identity.service';
import { MagicLinkService } from './magic-link.service';
import { EmailService } from '../email/email.service';
import { LoggerService } from '../common/logger.service';
import { HibpService } from './hibp.service';
import { LoginSecurityService } from './login-security.service';
import { JwksService } from '../common/jwks.service';
import { SignupPolicyService } from '../common/signup/signup-policy.service';
import { signupForExistingAddress, type PasswordSignup } from './password-signup';
import { MailBudgetService, requireMailBudget } from '../common/mail-budget/mail-budget.service';
import { logAccountCreated } from '../common/signup/account-created';
import { isDemoPersonaUser } from './demo-boundary';
import { SettingsService } from '../common/settings/settings.service';
import type { PasskeyAuthn } from './operator-assurance';
import type { TokenSubject } from './first-party-token';
import { TokenMintService } from '../tokens/token-mint.service';
import { assertAccountActive, isAccountDisabled, type AccountStateRow } from '../account/account-state';
import { AccountStateService, requireAccountState } from '../account/account-state.service';
import { refusal } from '../common/problem/refusal';
import { notifyNewDevice } from './new-device-notice';
import { noteAttempt } from '../security-events/attempt';
import { assertPasswordAcceptable } from './password-policy';
import { findUserByEmail } from '../common/email-identity';


@Injectable()
export class AuthService {
  private readonly logger = new LoggerService();

  private readonly tokenMint: TokenMintService;

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly identityService: IdentityService,
    private readonly magicLinkService: MagicLinkService,
    private readonly emailService: EmailService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly hibp: HibpService,
    private readonly loginSecurity: LoginSecurityService,
    private readonly jwksService: JwksService,
    private readonly signupPolicy: SignupPolicyService,
    // Optional: unit fixtures build this service without it, and then every
    // first-party token keeps the one-hour lifetime.
    @Optional() settings?: SettingsService,
    @Optional() private readonly accountState?: AccountStateService,
    @Optional() private readonly mailBudgetService?: MailBudgetService,
    // Optional: unit fixtures build this service without it, and it then
    // mints over the JwtService it was given (TokenMintService.over).
    @Optional() tokenMint?: TokenMintService,
  ) {
    this.logger.setContext('AuthService');
    this.tokenMint = tokenMint ?? TokenMintService.over({ jwt: jwtService, config: configService, settings });
  }

  /**
   * Resolve a user's DID from their id. Returns null if the user
   * doesn't exist or has no DID. Lets controllers stay out of the
   * persistence layer (see eslint import/no-restricted-paths).
   */
  async getUserDid(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { did: true } });
    return user?.did ?? null;
  }

  /**
   * Throw if HIBP is enabled and the password is in the breach
   * corpus. Wraps the HibpService check so call sites read cleanly.
   */
  private async enforceHibp(password: string): Promise<void> {
    try {
      await this.hibp.assertNotBreached(password);
    } catch (err: unknown) {
      if ((err as { code?: unknown })?.code === 'password_breached') {
        throw new BadRequestException({
          error: 'password_breached',
          message: (err as { message?: string }).message,
          breach_count: (err as { breachCount?: number }).breachCount,
        });
      }
      throw err;
    }
  }

  /** Welcome mail for a new account. Best effort: a failed send never fails the sign-up. */
  private async sendWelcomeEmail(user: User): Promise<void> {
    try {
      // `email` is set for every persisted user in these flows; `name` is optional.
      await this.emailService.sendWelcome({ email: user.email!, name: user.name ?? undefined });
    } catch (error: unknown) {
      this.logger.error('Failed to send welcome email', error instanceof Error ? error.message : 'Unknown error', { userId: user.id });
    }
  }

  /**
   * Register with email/password (legacy).
   *
   * The caller learns nothing about the address from the answer: a new
   * address, one that has an account and one that is waiting to be verified
   * all end the same way, after the same work (the password is hashed in
   * every case, and the sign-up is counted before the address is looked
   * up). `userId` is the unverified account the verification mail is for;
   * `own` says this call created it, so this caller chose its password.
   */
  async registerWithPassword(email: string, password: string, name?: string): Promise<PasswordSignup> {
    // Before anything is looked up or hashed: a disposable-mail address, or
    // one no mail can reach, gets no account, by this door or by the code
    // and link ones.
    await this.signupPolicy.assertMayRegister(email, 'password');
    assertPasswordAcceptable(password);
    // Refuses a password in the HIBP breach corpus; a no-op when HIBP is off.
    await this.enforceHibp(password);
    await this.signupPolicy.countSignup('password');
    const passwordHash = await bcrypt.hash(password, 10);

    const existing = await findUserByEmail(this.prisma, email);
    if (existing) {
      noteAttempt({ userId: existing.id, reason: 'address_taken' });
      return signupForExistingAddress(existing);
    }

    let user: User;
    try {
      user = await this.identityService.createIdentity(email, name);
    } catch (error: unknown) {
      // Two sign-ups for one address at once: the second finds it taken.
      if ((error as { code?: unknown })?.code !== 'P2002') throw error;
      noteAttempt({ reason: 'address_taken' });
      return { userId: null, own: false, verifiedOwner: false };
    }
    logAccountCreated({ door: 'password', userId: user.id, contactProven: false });
    await this.prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
    // No welcome mail: nobody has shown they read this mailbox yet. The
    // welcome follows the proof (IdentityEmailService).
    return { userId: user.id, own: true, verifiedOwner: false };
  }

  /** Best effort, to the verified owner of an address somebody tried to sign up with again. */
  async noticeAlreadyRegistered(email: string): Promise<void> {
    await this.emailService
      .sendAlreadyRegistered(email)
      .catch((e: unknown) => this.logger.error('Failed to send already-registered mail', e instanceof Error ? e.message : 'Unknown error'));
  }

  /**
   * Login with email/password (legacy).
   *
   * Account lockout: tracks `failedLoginCount` and applies exponential
   * backoff after the 5th consecutive miss (1m → 5m → 15m → 1h → 24h).
   * The `lockoutUntil` check runs BEFORE bcrypt.compare so a locked
   * account does not leak the password-correctness bit. Counter resets
   * to 0 on any successful login.
   */
  async loginWithPassword(
    email: string,
    password: string,
  ): Promise<{ user: User; accessToken: string }> {
    const user = await findUserByEmail(this.prisma, email, {
      select: {
        id: true,
        did: true,
        email: true,
        emailVerified: true,
        name: true,
        avatarUrl: true,
        passwordHash: true,
        metadata: true,
        failedLoginCount: true,
        lockoutUntil: true,
        disabledAt: true,
      },
    });

    noteAttempt({ userId: user?.id });
    if (!user || !user.passwordHash) {
      throw refusal(new UnauthorizedException('Invalid credentials'), 'bad_credentials', user ? 'no_password' : 'unknown_account');
    }
    // A disabled account gets the wrong-password answer, whatever was typed
    // (account-state.ts), and so does a locked one: the answer never says
    // an account exists. The owner is told of the lock by mail
    // (LoginSecurityService); the reason is in the security event.
    assertAccountActive(user);

    if (user.lockoutUntil && user.lockoutUntil > new Date()) {
      const retryAfter = Math.ceil((user.lockoutUntil.getTime() - Date.now()) / 1000);
      this.logger.auth('Login blocked: account locked', { userId: user.id, retryAfter });
      this.loginSecurity.recordAttempt('locked');
      throw refusal(new UnauthorizedException('Invalid credentials'), 'bad_credentials', 'account_locked');
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      this.loginSecurity.recordAttempt('invalid');
      this.loginSecurity.auditLoginFailed(user.did);
      await this.loginSecurity.recordFailedLogin(user.id);
      throw refusal(new UnauthorizedException('Invalid credentials'), 'bad_credentials');
    }

    if (user.failedLoginCount > 0 || user.lockoutUntil) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockoutUntil: null },
      });
    }

    this.loginSecurity.recordAttempt('success');
    this.loginSecurity.auditLoginSuccess(user.did);
    const accessToken = this.generateTokenForUser(user);
    // `user` is a selected subset but structurally satisfies the User contract
    // callers rely on (id/did/email/name/…); the omitted columns are unused here.
    return { user: user as User, accessToken };
  }

  /**
   * Send magic link to email
   */
  async sendMagicLink(email: string, oauthParams?: OAuthParamsDto, requester?: string): Promise<void> {
    const existingUser = await findUserByEmail(this.prisma, email);
    // A link to a disposable-mail address would create the account on click.
    // Nothing is sent and the answer stays the generic one, so the endpoint
    // still does not say whether an address has an account.
    noteAttempt({ userId: existingUser?.id });
    if (!existingUser && !(await this.signupPolicy.mayStart(email, 'magic-link'))) {
      noteAttempt({ reason: 'blocked_domain' });
      this.logger.auth('Magic link not sent: sign-up refused for this address');
      return;
    }
    const purpose = existingUser ? 'login' : 'register';

    // Asked before the link is made: over the budget for unproven
    // addresses nothing is stored or sent, and the answer is the same.
    const admission = await requireMailBudget(this.mailBudgetService).admit({ to: email, door: 'magic-link' });
    if (!admission) return noteAttempt({ reason: 'mail_budget' });

    const token = await this.magicLinkService.generateMagicLink(email, purpose, { oauthParams, requester });

    const frontendUrl = this.configService.get<string>('FRONTEND_URL', 'http://localhost:3000');
    const magicLinkUrl = `${frontendUrl}/verify?token=${token}`;

    await this.emailService.sendMagicLink(admission, magicLinkUrl, existingUser?.name ?? undefined);
  }

  /**
   * Verify magic link and authenticate
   */
  async verifyMagicLink(token: string, requester?: string): Promise<{
    user: User;
    accessToken: string;
    isNewUser: boolean;
    oauthParams: OAuthParamsDto | null;
  }> {
    const { user, isNewUser, oauthParams } = await this.magicLinkService.verifyMagicLink(token, requester);

    if (isNewUser) {
      await this.sendWelcomeEmail(user);
    }

    const accessToken = this.generateTokenForUser(user);
    return { user, accessToken, isNewUser, oauthParams };
  }

  /**
   * Request password reset. `oauthParams` (if the request came from inside an
   * /authorize flow) ride along with the token, as on a magic link.
   */
  async requestPasswordReset(email: string, oauthParams?: OAuthParamsDto): Promise<void> {
    const user = await findUserByEmail(this.prisma, email);

    // No reset mail for a disabled account: a reset is not a way back in.
    noteAttempt({ userId: user?.id });
    if (!user || isAccountDisabled(user)) return noteAttempt({ reason: user ? 'account_disabled' : 'unknown_account' });

    // An account whose address nobody proved: the reset mail goes to a
    // mailbox that may be a stranger's, so it is counted like a sign-up mail.
    // Asked before the token is replaced, so a refusal leaves an earlier link working.
    const admission = await requireMailBudget(this.mailBudgetService).admit({ to: user.email!, door: 'password-reset' });
    if (!admission) return noteAttempt({ reason: 'mail_budget' });

    const resetToken = crypto.randomBytes(32).toString('base64url');
    const resetTokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');
    const resetExpires = new Date();
    resetExpires.setHours(resetExpires.getHours() + 1);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordResetToken: resetTokenHash,
        passwordResetExpires: resetExpires,
        // A fresh request replaces any continuation an older link carried.
        passwordResetOAuthParams: oauthParams?.clientId
          ? (oauthParams as unknown as Prisma.InputJsonValue)
          : Prisma.DbNull,
      },
    });

    const frontendUrl = this.configService.get<string>('FRONTEND_URL', 'http://localhost:3000');
    const resetUrl = `${frontendUrl}/reset-password?token=${resetToken}`;

    // Not waited for: how long the mail server takes must not tell an
    // address that has an account from one that has none.
    void this.emailService
      .sendPasswordReset(admission, resetUrl, user.name ?? undefined)
      .catch((e: unknown) => this.logger.error('Failed to send password reset mail', e instanceof Error ? e.message : 'Unknown error'));
  }

  /**
   * Reset password with token
   */
  async resetPassword(token: string, newPassword: string): Promise<{
    user: User;
    accessToken: string;
    oauthParams: OAuthParamsDto | null;
  }> {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const user = await this.prisma.user.findFirst({
      where: { passwordResetToken: tokenHash },
    });

    noteAttempt({ userId: user?.id, email: user?.email });
    if (!user || isAccountDisabled(user)) {
      throw refusal(new BadRequestException('Invalid reset token'), 'invalid_code', 'token_invalid');
    }

    if (!user.passwordResetExpires || user.passwordResetExpires < new Date()) {
      throw refusal(new BadRequestException('Reset token expired'), 'invalid_code', 'token_expired');
    }

    assertPasswordAcceptable(newPassword);
    await this.enforceHibp(newPassword);

    // The link is taken before anything is changed, and only by the request
    // that still finds it: of two that arrive with one link at the same
    // moment, one sets a password and the other is told the link is spent.
    const claimed = await this.prisma.user.updateMany({
      where: { id: user.id, passwordResetToken: tokenHash, passwordResetExpires: { gt: new Date() } },
      data: { passwordResetToken: null, passwordResetExpires: null, passwordResetOAuthParams: Prisma.DbNull },
    });
    if (claimed.count !== 1) {
      throw refusal(new BadRequestException('Invalid reset token'), 'invalid_code', 'token_invalid');
    }

    // The reset link is the first proof of this address: what was on the
    // account before it does not survive (AccountStateService.proveEmail).
    const accountState = requireAccountState(this.accountState);
    if (!user.emailVerified) await accountState.proveEmail(user.id, { method: 'password-reset' });

    const passwordHash = await bcrypt.hash(newPassword, 10);
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        // The reset link went to this address and came back: that is the
        // proof a verification link asks for (verified-email.ts).
        emailVerified: true,
        // The wrong-password backoff was counted against the old password.
        // (A lock an operator set never gets here: the account is disabled.)
        failedLoginCount: 0,
        lockoutUntil: null,
      },
    });

    // Whoever was signed in with the old password is signed out: refresh
    // tokens and browser sessions end here, before the caller binds a new one.
    await accountState.endSessions(user.id);

    const oauthParams = (user.passwordResetOAuthParams ?? null) as OAuthParamsDto | null;
    return { user: updated, accessToken: this.generateTokenForUser(updated), oauthParams };
  }

  /**
   * Validate user by ID
   */
  async validateUser(userId: string): Promise<User> {
    const user = await this.identityService.getIdentityById(userId);
    // Every bearer token and every session resolves its account here
    // (JwtStrategy, JwtOrSessionGuard, /session/me): a disabled one is nobody.
    assertAccountActive(user);
    return user;
  }

  /**
   * Generate JWT access token for user (public - for session-based auth)
   */
  generateTokenForUser(user: TokenSubject, authn?: PasskeyAuthn): string {
    // No sign-in path may end in a token for a demo persona (demo-boundary.ts).
    if (isDemoPersonaUser(user)) throw new UnauthorizedException();
    // Nor in one for a disabled account, whichever method resolved it.
    assertAccountActive(user as AccountStateRow);
    return this.tokenMint.session({ user, authn });
  }

  /**
   * Verify JWT token
   */
  async verifyToken(token: string): Promise<Record<string, unknown>> {
    try {
      // Resolve the verification key by the token's kid so tokens signed by
      // any published key verify during a rotation overlap (RS256 mode).
      if (this.jwksService.isRs256Enabled()) {
        return this.jwtService.verify<Record<string, unknown>>(token, {
          publicKey: this.jwksService.verificationKeyForToken(token),
        });
      }
      return this.jwtService.verify<Record<string, unknown>>(token);
    } catch {
      throw refusal(new UnauthorizedException('Invalid token'), 'unauthenticated');
    }
  }

  /**
   * The client an `id_token_hint` was issued to, or null when the hint is not
   * a token this IdP signed. Expiry is ignored on purpose: OIDC RP-initiated
   * logout sends the ID token the RP holds, which is usually expired by then.
   * The signature is still checked against the published keys.
   */
  async idTokenHintClientId(token: string): Promise<string | null> {
    try {
      const options = { ignoreExpiration: true };
      const payload = this.jwksService.isRs256Enabled()
        ? this.jwtService.verify<Record<string, unknown>>(token, {
            ...options,
            publicKey: this.jwksService.verificationKeyForToken(token),
          })
        : this.jwtService.verify<Record<string, unknown>>(token, options);
      const aud = payload.aud;
      if (typeof aud === 'string') return aud;
      if (Array.isArray(aud) && aud.length === 1 && typeof aud[0] === 'string') return aud[0];
      return typeof payload.azp === 'string' ? payload.azp : null;
    } catch {
      return null;
    }
  }

  /** If the sign-in is from a device this account has not used: remember it and say so by mail. */
  async notifyNewDeviceIfNeeded(userId: string, opts: { userAgent?: string; ip?: string }): Promise<void> {
    await notifyNewDevice({ prisma: this.prisma, emailService: this.emailService, logger: this.logger }, userId, opts);
  }
}
