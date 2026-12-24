import { Injectable, Logger, NotFoundException, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { IdentityService } from './identity.service';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';

@Injectable()
export class IdentityEmailService {
  private readonly logger = new Logger(IdentityEmailService.name);

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly configService: ConfigService,
    private readonly identityService: IdentityService,
  ) {}

  /**
   * Request email change
   */
  async requestEmailChange(userId: string, newEmail: string, password: string): Promise<void> {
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
        throw new UnauthorizedException('Invalid password');
      }
    }

    const existingUser = await this.prisma.user.findUnique({ where: { email: newEmail } });
    if (existingUser) {
      throw new BadRequestException('Email is already in use');
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date();
    expires.setHours(expires.getHours() + 24);

    const fullUser = await this.identityService.getIdentityById(userId);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        metadata: {
          ...(fullUser.metadata as Record<string, unknown>),
          pendingEmailChange: {
            newEmail,
            token,
            expires: expires.toISOString(),
          },
        } as Prisma.InputJsonValue,
      },
    });

    const rpOrigin = this.configService.get('RP_ORIGIN') || 'http://localhost:3000';
    const verificationLink = `${rpOrigin}/verify-email?token=${token}&type=change`;
    // A user requesting an email change always has a current email on file.
    await this.emailService.sendEmailChangeVerification(newEmail, user.email!, verificationLink);
  }

  /**
   * Drop a pending email change without completing it.
   *
   * Needed because the request is otherwise irrevocable for 24h: a user who
   * typos the address has no way back and no way to start a fresh request
   * for the correct one until the old token lapses.
   */
  async cancelEmailChange(userId: string): Promise<void> {
    const user = await this.identityService.getIdentityById(userId);
    const metadata = (user.metadata as Record<string, unknown> | null) ?? {};

    if (!metadata['pendingEmailChange']) {
      throw new BadRequestException('No pending email change');
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        metadata: { ...metadata, pendingEmailChange: null } as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Resend email verification
   */
  async resendEmailVerification(userId: string): Promise<void> {
    const user = await this.identityService.getIdentityById(userId);

    if (user.emailVerified) {
      throw new BadRequestException('Email is already verified');
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date();
    expires.setHours(expires.getHours() + 24);

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        emailVerificationToken: token,
        emailVerificationExpires: expires,
      },
    });

    const rpOrigin = this.configService.get('RP_ORIGIN') || 'http://localhost:3000';
    const verificationLink = `${rpOrigin}/verify-email?token=${token}`;
    // An account with an unverified email necessarily has an email on file.
    await this.emailService.sendEmailVerification(user.email!, verificationLink);
  }

  /**
   * The link a password sign-up needs before it is issued any token
   * (verified-email.ts). Best effort, like the welcome mail: a failed send
   * never fails the sign-up, and the account page sends it again.
   */
  async sendVerificationBestEffort(userId: string): Promise<void> {
    try {
      await this.resendEmailVerification(userId);
    } catch (error: unknown) {
      this.logger.error(`Verification mail not sent: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }

  /**
   * Verify email with token
   */
  async verifyEmail(token: string): Promise<{ success: boolean; message: string }> {
    // Regular email verification
    const user = await this.prisma.user.findFirst({
      where: { emailVerificationToken: token },
    });

    if (user) {
      if (user.emailVerificationExpires && user.emailVerificationExpires < new Date()) {
        throw new BadRequestException('Verification link has expired');
      }

      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          emailVerified: true,
          emailVerificationToken: null,
          emailVerificationExpires: null,
        },
      });

      return { success: true, message: 'Email verified successfully' };
    }

    // Email change verification via JSONB query
    const emailChangeUser = await this.prisma.user.findFirst({
      where: {
        metadata: {
          path: ['pendingEmailChange', 'token'],
          equals: token,
        },
      },
    });

    if (emailChangeUser) {
      const changeMeta = emailChangeUser.metadata as Record<string, unknown> | null;
      // Written by requestEmailChange() with string newEmail/expires fields.
      const pending = changeMeta?.['pendingEmailChange'] as
        | { newEmail: string; expires: string }
        | undefined;
      if (pending && new Date(pending.expires) < new Date()) {
        throw new BadRequestException('Verification link has expired');
      }

      await this.prisma.user.update({
        where: { id: emailChangeUser.id },
        data: {
          email: pending!.newEmail,
          emailVerified: true,
          metadata: {
            ...(changeMeta ?? {}),
            pendingEmailChange: null,
          } as Prisma.InputJsonValue,
        },
      });

      return { success: true, message: 'Email changed successfully' };
    }

    throw new BadRequestException('Invalid verification token');
  }
}
