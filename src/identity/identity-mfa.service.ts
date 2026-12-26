import { Injectable, NotFoundException, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { IdentityService } from './identity.service';
import { FieldCrypto } from '../common/field-crypto';
import { generateBackupCodes, countBackupCodes } from './backup-codes';
import { setAccountMetadataKey } from './user-metadata';
import * as bcrypt from 'bcryptjs';
import * as speakeasy from 'speakeasy';
import * as QRCode from 'qrcode';
import { refusal } from '../common/problem/refusal';
import { SecondFactorService } from './second-factor.service';

/** One after another with the asynchronous hash, which yields between rounds: ten synchronous ones held every other request. */
async function hashBackupCodes(codes: string[]): Promise<string[]> {
  const hashes: string[] = [];
  for (const code of codes) hashes.push(await bcrypt.hash(code, 10));
  return hashes;
}

@Injectable()
export class IdentityMfaService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly identityService: IdentityService,
    private readonly fieldCrypto: FieldCrypto,
    private readonly secondFactor: SecondFactorService,
  ) {}

  /**
   * Get security status for user
   */
  async getSecurityStatus(userId: string): Promise<{
    hasPassword: boolean;
    twoFactorEnabled: boolean;
    passkeysCount: number;
    walletsCount: number;
    emailVerified: boolean;
    backupCodesRemaining: number;
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        passwordHash: true,
        twoFactorEnabled: true,
        emailVerified: true,
        metadata: true,
        passkeys: { select: { id: true } },
        wallets: { select: { id: true } },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return {
      hasPassword: !!user.passwordHash,
      twoFactorEnabled: user.twoFactorEnabled,
      passkeysCount: user.passkeys.length,
      walletsCount: user.wallets.length,
      emailVerified: user.emailVerified,
      // Codes are consumed one per use (second-factor.service.ts). Surfacing the count
      // lets the UI warn before the user runs out and locks themselves out.
      backupCodesRemaining: countBackupCodes(user.metadata),
    };
  }

  /**
   * Mint a fresh set of backup codes, invalidating the previous set.
   *
   * Password-gated: possession of a live session is not enough to re-key a
   * recovery factor. Previously the only set a user ever saw was the one
   * shown once at enable-time — losing it meant losing the account.
   */
  async regenerateBackupCodes(userId: string, password: string): Promise<{ backupCodes: string[] }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true, twoFactorEnabled: true, metadata: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (!user.twoFactorEnabled) {
      throw new BadRequestException('2FA is not enabled');
    }
    if (user.passwordHash) {
      const isValid = await bcrypt.compare(password, user.passwordHash);
      if (!isValid) {
        throw refusal(new UnauthorizedException('Invalid password'), 'bad_credentials');
      }
    }

    const backupCodes = generateBackupCodes();
    await this.storeBackupCodes(userId, await hashBackupCodes(backupCodes));

    return { backupCodes };
  }

  /**
   * Setup 2FA - generate secret and QR code
   */
  async setup2FA(userId: string): Promise<{ secret: string; qrCode: string; otpauthUrl: string }> {
    const user = await this.identityService.getIdentityById(userId);

    if (user.twoFactorEnabled) {
      throw new BadRequestException('2FA is already enabled');
    }

    const secret = speakeasy.generateSecret({
      name: `INITE (${user.email})`,
      issuer: 'INITE Identity',
      length: 20,
    });

    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorSecret: this.fieldCrypto.encrypt(secret.base32) },
    });

    const qrCode = await QRCode.toDataURL(secret.otpauth_url!);

    return {
      secret: secret.base32,
      qrCode,
      otpauthUrl: secret.otpauth_url!,
    };
  }

  /**
   * Enable 2FA after verifying code
   */
  async enable2FA(userId: string, code: string): Promise<{ success: boolean; backupCodes?: string[] }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, twoFactorSecret: true, twoFactorEnabled: true, metadata: true },
    });

    if (!user || !user.twoFactorSecret) {
      throw new BadRequestException('2FA not set up. Please run setup first.');
    }

    if (user.twoFactorEnabled) {
      throw new BadRequestException('2FA is already enabled');
    }

    // Counted per account and taken once, as at sign-in: the code that turns
    // two-factor on does not also complete a sign-in.
    await this.secondFactor.verifyAuthenticator(userId, user.twoFactorSecret, code);

    const backupCodes = generateBackupCodes();

    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorEnabled: true },
    });
    await this.storeBackupCodes(userId, await hashBackupCodes(backupCodes));

    return { success: true, backupCodes };
  }

  /**
   * Disable 2FA
   */
  async disable2FA(userId: string, code: string, password: string): Promise<{ success: boolean }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true, twoFactorSecret: true, twoFactorEnabled: true, metadata: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (!user.twoFactorEnabled) {
      throw new BadRequestException('2FA is not enabled');
    }

    if (user.passwordHash) {
      const isValid = await bcrypt.compare(password, user.passwordHash);
      if (!isValid) {
        throw refusal(new UnauthorizedException('Invalid password'), 'bad_credentials');
      }
    }

    await this.secondFactor.verifyAuthenticator(userId, user.twoFactorSecret!, code);

    // Drop the recovery codes with the factor. Leaving the hashes behind
    // meant a later re-enable silently inherited the old set, and the codes
    // outlived the secret they were meant to back up.
    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorEnabled: false, twoFactorSecret: null },
    });
    await this.storeBackupCodes(userId, []);
    await this.secondFactor.forget(userId);

    return { success: true };
  }

  /**
   * Sets the one metadata key this service owns. Never the whole object: the
   * blob also carries the account's platform privilege (user-metadata.ts).
   */
  private async storeBackupCodes(userId: string, hashes: string[]): Promise<void> {
    await setAccountMetadataKey(this.prisma, userId, { key: 'backupCodes', value: hashes });
  }
}
