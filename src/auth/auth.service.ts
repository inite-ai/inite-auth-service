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
import { isDemoPersonaUser } from './demo-boundary';
import { SettingsService } from '../common/settings/settings.service';
import type { PasskeyAuthn } from './operator-assurance';
import { firstPartyToken, type TokenSubject } from './first-party-token';


@Injectable()
export class AuthService {
  private readonly logger = new LoggerService();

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
    @Optional() private readonly settings?: SettingsService,
  ) {
    this.logger.setContext('AuthService');
  }

  /**
   * Resolve a user's DID from their id. Returns null if the user
   * doesn't exist or has no DID. Lets controllers stay out of the
   * persistence layer (see eslint import/no-restricted-paths).
   */
  async getUserDid(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { did: true },
    });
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
      const emailSent = await this.emailService.sendWelcome({ email: user.email!, name: user.name ?? undefined });
      if (emailSent) {
        this.logger.auth('Welcome email sent', { email: user.email, userId: user.id });
      } else {
        this.logger.error('Failed to send welcome email', 'Email service returned false', { email: user.email, userId: user.id });
      }
    } catch (error: unknown) {
      this.logger.error('Failed to send welcome email', error instanceof Error && error.message ? error.message : 'Unknown error', { email: user.email, userId: user.id, error });
    }
  }

  /**
   * Register with email/password (legacy)
   */
  async registerWithPassword(
    email: string,
    password: string,
    name?: string,
  ): Promise<{ user: User; accessToken: string }> {
    // Before anything is looked up or hashed: a disposable-mail address gets
    // no account, by this door or by the code and link ones.
    this.signupPolicy.assertEmailAllowed(email);

    const existingUser = await this.prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      throw new BadRequestException('User with this email already exists');
    }

    // Reject passwords known to be in the HIBP breach corpus when
    // the operator enabled HIBP. No-op when disabled.
    await this.enforceHibp(password);

    await this.signupPolicy.countSignup();
    let user = await this.identityService.createIdentity(email, name);

    const passwordHash = await bcrypt.hash(password, 10);
    user = await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });

    await this.sendWelcomeEmail(user);

    const accessToken = this.generateAccessToken(user);
    return { user, accessToken };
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
    const user = await this.prisma.user.findUnique({
      where: { email },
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
      },
    });

    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (user.lockoutUntil && user.lockoutUntil > new Date()) {
      const retryAfter = Math.ceil((user.lockoutUntil.getTime() - Date.now()) / 1000);
      this.logger.auth('Login blocked: account locked', { userId: user.id, retryAfter });
      this.loginSecurity.recordAttempt('locked');
      throw new UnauthorizedException(
        `Account temporarily locked. Try again in ${retryAfter}s.`,
      );
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      this.loginSecurity.recordAttempt('invalid');
      this.loginSecurity.auditLoginFailed(user.did);
      await this.loginSecurity.recordFailedLogin(user.id, user.failedLoginCount);
      throw new UnauthorizedException('Invalid credentials');
    }

    if (user.failedLoginCount > 0 || user.lockoutUntil) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockoutUntil: null },
      });
    }

    this.loginSecurity.recordAttempt('success');
    this.loginSecurity.auditLoginSuccess(user.did);
    const accessToken = this.generateAccessToken(user);
    // `user` is a selected subset but structurally satisfies the User contract
    // callers rely on (id/did/email/name/…); the omitted columns are unused here.
    return { user: user as User, accessToken };
  }

  /**
   * Send magic link to email
   */
  async sendMagicLink(email: string, oauthParams?: OAuthParamsDto): Promise<void> {
    const existingUser = await this.prisma.user.findUnique({ where: { email } });
    // A link to a disposable-mail address would create the account on click.
    // Nothing is sent and the answer stays the generic one, so the endpoint
    // still does not say whether an address has an account.
    if (!existingUser && this.signupPolicy.isRefusedEmail(email)) {
      this.logger.auth('Magic link not sent: sign-up refused for this address');
      return;
    }
    const purpose = existingUser ? 'login' : 'register';

    const token = await this.magicLinkService.generateMagicLink(email, purpose, oauthParams);

    const frontendUrl = this.configService.get<string>('FRONTEND_URL', 'http://localhost:3000');
    const magicLinkUrl = `${frontendUrl}/verify?token=${token}`;

    await this.emailService.sendMagicLink(email, magicLinkUrl, existingUser?.name ?? undefined);
  }

  /**
   * Verify magic link and authenticate
   */
  async verifyMagicLink(token: string): Promise<{
    user: User;
    accessToken: string;
    isNewUser: boolean;
    oauthParams: OAuthParamsDto | null;
  }> {
    const { user, isNewUser, oauthParams } = await this.magicLinkService.verifyMagicLink(token);

    if (isNewUser) {
      await this.sendWelcomeEmail(user);
    }

    const accessToken = this.generateAccessToken(user);
    return { user, accessToken, isNewUser, oauthParams };
  }

  /**
   * Request password reset. `oauthParams` (if the request came from inside an
   * /authorize flow) ride along with the token, as on a magic link.
   */
  async requestPasswordReset(email: string, oauthParams?: OAuthParamsDto): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email } });

    if (!user) return;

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

    await this.emailService.sendPasswordReset(
      // `user` was just loaded by its email, so `email` is present; `name` is optional.
      { email: user.email!, name: user.name ?? undefined },
      resetUrl,
    );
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

    if (!user) {
      throw new BadRequestException('Invalid reset token');
    }

    if (!user.passwordResetExpires || user.passwordResetExpires < new Date()) {
      throw new BadRequestException('Reset token expired');
    }

    await this.enforceHibp(newPassword);

    const passwordHash = await bcrypt.hash(newPassword, 10);
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        // The reset link went to this address and came back: that is the
        // proof a verification link asks for (verified-email.ts).
        emailVerified: true,
        passwordResetToken: null,
        passwordResetExpires: null,
        passwordResetOAuthParams: Prisma.DbNull,
      },
    });

    const oauthParams = (user.passwordResetOAuthParams ?? null) as OAuthParamsDto | null;
    return { user: updated, accessToken: this.generateAccessToken(updated), oauthParams };
  }

  /**
   * Validate user by ID
   */
  async validateUser(userId: string): Promise<User> {
    return await this.identityService.getIdentityById(userId);
  }

  /**
   * Generate JWT access token (internal)
   */
  private generateAccessToken(user: TokenSubject): string {
    return this.generateTokenForUser(user);
  }

  /**
   * Generate JWT access token for user (public - for session-based auth)
   */
  generateTokenForUser(user: TokenSubject, authn?: PasskeyAuthn): string {
    // No sign-in path may end in a token for a demo persona (demo-boundary.ts).
    if (isDemoPersonaUser(user)) throw new UnauthorizedException();
    const { payload, expiresIn } = firstPartyToken(this.settings, user, authn);
    return this.jwtService.sign(payload, { expiresIn });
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
      throw new UnauthorizedException('Invalid token');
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

  /**
   * If login is from a new device, record it and send "new device" email.
   */
  async notifyNewDeviceIfNeeded(
    userId: string,
    opts: { userAgent?: string; ip?: string },
  ): Promise<void> {
    const raw = [opts.userAgent || '', opts.ip || ''].join('|');
    if (!raw.trim()) return;

    const fingerprint = crypto.createHash('sha256').update(raw).digest('hex');

    const existing = await this.prisma.userKnownDevice.findUnique({
      where: { userId_fingerprint: { userId, fingerprint } },
    });
    if (existing) return;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true },
    });
    if (!user?.email) return;

    await this.prisma.userKnownDevice.create({
      data: { userId, fingerprint },
    });

    const deviceInfo = opts.userAgent
      ? opts.userAgent.replace(/\s+/g, ' ').slice(0, 120)
      : undefined;

    try {
      const sent = await this.emailService.sendNewDeviceLogin(
        { email: user.email, name: user.name ?? undefined },
        deviceInfo,
      );
      if (sent) {
        this.logger.auth('New device login email sent', { userId, email: user.email });
      }
    } catch (error: unknown) {
      this.logger.error('Failed to send new device email', error instanceof Error ? error.message : undefined, { userId });
    }
  }
}
