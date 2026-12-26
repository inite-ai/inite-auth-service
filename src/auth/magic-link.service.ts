import { Injectable, BadRequestException, HttpException, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { OAuthParamsDto } from '../common/dto/oauth-params.dto';
import { IdentityService } from '../identity/identity.service';
import { MagicLink, Prisma, User } from '@prisma/client';
import { SignupPolicyService } from '../common/signup/signup-policy.service';
import { logAccountCreated } from '../common/signup/account-created';
import { assertAccountActive } from '../account/account-state';
import { AccountStateService, requireAccountState } from '../account/account-state.service';
import { mailedTokenHash } from '../identity/pending-email-change';
import { refusal } from '../common/problem/refusal';
import { noteAttempt } from '../security-events/attempt';
import { findUserByEmail, normaliseEmail } from '../common/email-identity';

@Injectable()
export class MagicLinkService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly identityService: IdentityService,
    private readonly signupPolicy: SignupPolicyService,
    @Optional() private readonly accountState?: AccountStateService,
  ) {}

  /**
   * Generate a sign-in link token. Only its SHA-256 is stored: a reader of
   * the table holds nothing the verify endpoint accepts.
   */
  async generateMagicLink(
    email: string,
    purpose: 'login' | 'register' | 'verify-email',
    opts: { oauthParams?: OAuthParamsDto; requester?: string } = {},
  ): Promise<string> {
    const token = crypto.randomBytes(32).toString('base64url');

    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 15);

    const existingUser = await findUserByEmail(this.prisma, email);

    await this.prisma.magicLink.create({
      data: {
        token: mailedTokenHash(token),
        email: normaliseEmail(email),
        userId: existingUser?.id,
        purpose,
        expiresAt,
        used: false,
        // The browser that asked, so the continuation below resumes only there.
        requesterHash: opts.requester ? mailedTokenHash(opts.requester) : null,
        // Store the OAuth params blob as JSON, or a DB NULL when absent.
        // Runtime value is unchanged; the cast only satisfies Prisma's Json input type.
        oauthParams: (opts.oauthParams?.clientId
          ? opts.oauthParams
          : null) as unknown as Prisma.InputJsonValue,
      },
    });

    return token;
  }

  /**
   * Verify a sign-in link. `requester` is the cookie value of the browser
   * presenting it.
   */
  async verifyMagicLink(token: string, requester?: string): Promise<{
    user: User;
    isNewUser: boolean;
    oauthParams: OAuthParamsDto | null;
  }> {
    const tokenHash = mailedTokenHash(token);
    const now = new Date();
    // One conditional write: of two requests carrying the link, one uses it.
    const { count } = await this.prisma.magicLink.updateMany({
      where: { token: tokenHash, used: false, expiresAt: { gt: now } },
      data: { used: true, usedAt: now },
    });
    const magicLink = count === 1 ? await this.prisma.magicLink.findUnique({ where: { token: tokenHash } }) : null;
    if (!magicLink) {
      throw refusal(new BadRequestException('Invalid or expired magic link'), 'invalid_code', 'token_invalid');
    }

    try {
      return await this.signInWith(magicLink, requester);
    } catch (error: unknown) {
      // Over a sign-up limit: the link was good and nothing came of it, so
      // it works again when the limit has room.
      if (error instanceof HttpException && error.getStatus() === 429) {
        await this.prisma.magicLink.updateMany({
          where: { token: tokenHash, used: true },
          data: { used: false, usedAt: null },
        });
      }
      throw error;
    }
  }

  /**
   * The address had no account when the link was mailed and has one now
   * (a password sign-up, a code). The link still proves the mailbox: it signs
   * in to that account, as a link asked for after the sign-up would have.
   */
  private async accountMadeMeanwhile(email: string): Promise<User> {
    const found = await this.prisma.user.findUnique({ where: { email } });
    if (!found) throw refusal(new BadRequestException('User not found'), 'invalid_request');
    noteAttempt({ userId: found.id });
    assertAccountActive(found);
    return found;
  }

  /** The account a used link signs in, created or proven as the link allows. */
  private async signInWith(
    magicLink: MagicLink,
    requester?: string,
  ): Promise<{ user: User; isNewUser: boolean; oauthParams: OAuthParamsDto | null }> {
    let user: User;
    let isNewUser = false;
    noteAttempt({ email: magicLink.email, userId: magicLink.userId });

    if (magicLink.userId) {
      const found = await this.prisma.user.findUnique({
        where: { id: magicLink.userId },
      });
      if (!found) {
        throw refusal(new BadRequestException('User not found'), 'invalid_request');
      }
      // A link mailed to a disabled account signs nobody in.
      assertAccountActive(found);
      user = found;
    } else {
      // A link issued before the address's domain was blocked creates nothing.
      this.signupPolicy.assertEmailAllowed(magicLink.email, 'magic-link');
      await this.signupPolicy.admitProof({ email: magicLink.email, door: 'magic-link' });
      await this.signupPolicy.countSignup('magic-link');
      const created = await this.identityService.createIdentity(magicLink.email).catch((error: unknown) => {
        // The address is unique: it got an account after the link was mailed.
        if ((error as { code?: unknown })?.code === 'P2002') return null;
        throw error;
      });
      if (created) {
        user = created;
        logAccountCreated({
          door: 'magic-link',
          userId: user.id,
          clientId: (magicLink.oauthParams as OAuthParamsDto | null)?.clientId,
          contactProven: true,
        });
        isNewUser = true;
      } else {
        user = await this.accountMadeMeanwhile(magicLink.email);
      }
    }

    if (!user.emailVerified) {
      user = await this.firstProof(user, isNewUser);
    }

    // The continuation was chosen by whoever asked for the link. It is
    // resumed only in the browser that asked; anywhere else the link signs
    // in and resumes nothing.
    const sameBrowser =
      !!magicLink.requesterHash && !!requester && magicLink.requesterHash === mailedTokenHash(requester);
    return {
      user,
      isNewUser,
      oauthParams: sameBrowser ? (magicLink.oauthParams as OAuthParamsDto | null) : null,
    };
  }

  /**
   * The link came back from the mailbox. For an account that existed before
   * this proof, what was put on it earlier goes (AccountStateService).
   */
  private async firstProof(user: User, isNewUser: boolean): Promise<User> {
    if (isNewUser) {
      return this.prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
    }
    await requireAccountState(this.accountState).proveEmail(user.id, { method: 'magic-link' });
    return (await this.prisma.user.findUnique({ where: { id: user.id } })) ?? user;
  }

  private readonly logger = new Logger(MagicLinkService.name);

  /**
   * Cleanup expired magic links — runs every hour
   */
  @Cron(CronExpression.EVERY_HOUR)
  async cleanupExpired(): Promise<void> {
    const { count } = await this.prisma.magicLink.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    if (count) {
      this.logger.log(`Deleted ${count} expired magic links`);
    }
  }
}
