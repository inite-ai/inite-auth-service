import { Injectable, NotFoundException, BadRequestException, UnauthorizedException, Optional } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { IdentityService } from './identity.service';
import { omit } from '../common/sanitize';
import * as bcrypt from 'bcryptjs';
import { SsfEmitterService } from '../ssf/ssf-emitter.service';
import { ERASED_REPLAY, keptPairsIn } from '../oauth/refresh-grace';
import { CAEP_EVENTS } from '../ssf/caep-event-types';

@Injectable()
export class IdentityAccountService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly identityService: IdentityService,
    @Optional() private readonly ssf?: SsfEmitterService,
  ) {}

  /**
   * Update user profile
   */
  async updateProfile(
    userId: string,
    data: { name?: string; avatarUrl?: string; bio?: string; location?: string; profession?: string },
  ): Promise<User> {
    await this.identityService.getIdentityById(userId);

    const updateData: Prisma.UserUpdateInput = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.avatarUrl !== undefined) updateData.avatarUrl = data.avatarUrl;
    if (data.bio !== undefined) updateData.bio = data.bio;
    if (data.location !== undefined) updateData.location = data.location;
    if (data.profession !== undefined) updateData.profession = data.profession;

    return await this.prisma.user.update({
      where: { id: userId },
      data: updateData,
    });
  }

  /**
   * Change user password
   */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, passwordHash: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (user.passwordHash) {
      const isValid = await bcrypt.compare(currentPassword, user.passwordHash);
      if (!isValid) {
        throw new UnauthorizedException('Current password is incorrect');
      }
    }

    if (newPassword.length < 8) {
      throw new BadRequestException('Password must be at least 8 characters long');
    }
    if (!/[A-Z]/.test(newPassword)) {
      throw new BadRequestException('Password must contain at least one uppercase letter');
    }
    if (!/[0-9]/.test(newPassword)) {
      throw new BadRequestException('Password must contain at least one number');
    }

    const newPasswordHash = await bcrypt.hash(newPassword, 10);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: newPasswordHash },
    });

    // Cut every outstanding refresh token. A password change is the move a
    // user makes when they think someone else is in the account, and it was
    // previously cosmetic against an attacker already holding a refresh
    // token — that token stayed valid for its full 7 days.
    await this.prisma.refreshToken.updateMany({
      where: { userId, revoked: false },
      data: { revoked: true, revokedAt: new Date() },
    });
    // ...and every pair kept for the refresh reuse grace.
    await this.prisma.refreshToken.updateMany({
      where: keptPairsIn({ userId }),
      data: ERASED_REPLAY,
    });

    // Notify so the user has a compromise-recovery surface (the
    // email contains the password-reset link). Fire-and-forget: the
    // password is already changed; an SMTP hiccup should not roll it
    // back or 500 the request.
    this.emailService
      .sendPasswordChanged({
        // A password-login account always has an email on file.
        email: user.email!,
        name: user.name ?? undefined,
      })
      .catch(() => {
        /* logged inside EmailService */
      });
  }

  /**
   * Update user metadata
   */
  async updateMetadata(userId: string, metadata: Record<string, unknown>): Promise<User> {
    const user = await this.identityService.getIdentityById(userId);
    // Never let a client escalate privilege by writing isAdmin/roles into
    // its own metadata — those are managed by the admin path only.
    // isSuperadmin and companyId decide the admin scope (admin-scope.ts) and
    // the platform_role claim; isDemo/persona mark a demo account.
    const safeMetadata = omit(metadata, [
      'isAdmin',
      'isSuperadmin',
      'roles',
      'companyId',
      'isDemo',
      'persona',
    ]);
    return await this.prisma.user.update({
      where: { id: userId },
      data: {
        metadata: {
          ...(user.metadata as Record<string, unknown>),
          ...safeMetadata,
        } as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Export all user data
   */
  async exportUserData(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { wallets: true, passkeys: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return {
      exportedAt: new Date().toISOString(),
      identity: {
        id: user.id,
        did: user.did,
        email: user.email,
        emailVerified: user.emailVerified,
        name: user.name,
        avatarUrl: user.avatarUrl,
        bio: user.bio,
        location: user.location,
        profession: user.profession,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
      security: {
        twoFactorEnabled: user.twoFactorEnabled,
        passkeysCount: user.passkeys?.length || 0,
      },
      wallets: user.wallets?.map(w => ({
        address: w.address,
        chain: w.chain,
        linkedAt: w.linkedAt,
      })) || [],
      passkeys: user.passkeys?.map(p => ({
        id: p.id,
        deviceName: p.deviceName,
        deviceType: p.deviceType,
        createdAt: p.createdAt,
        lastUsedAt: p.lastUsedAt,
      })) || [],
    };
  }

  /**
   * Delete user account and all related data
   */
  async deleteAccount(userId: string, password: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, did: true, passwordHash: true },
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

    // Cascade delete handles related records
    await this.prisma.user.delete({ where: { id: userId } });

    // Relying parties keep their own copy of the user keyed by DID; without
    // this they never learn the account is gone and keep its data forever.
    if (user.did) {
      await this.ssf?.emit({
        eventType: CAEP_EVENTS.accountPurged,
        subject: user.did,
        claims: { reason: 'user_delete' },
      });
    }
  }
}
