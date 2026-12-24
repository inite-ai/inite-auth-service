import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';

/**
 * A passkey added to or removed from an account is a change to who can sign
 * in: it is written to the audit log and the account's address is told.
 * Best effort on purpose — neither a mail nor an audit failure undoes a
 * ceremony that already completed.
 */
@Injectable()
export class PasskeyNoticeService {
  private readonly logger = new Logger(PasskeyNoticeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    @Optional() private readonly audit?: OAuthAuditService,
  ) {}

  async changed(userId: string, change: 'added' | 'removed', passkeyId?: string): Promise<void> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { did: true, email: true, name: true },
      });
      await this.audit?.record({
        event: `passkey.${change}`,
        sub: user?.did,
        success: true,
        metadata: { userId, passkeyId: passkeyId ?? null },
      });
      if (user?.email) {
        await this.email.sendPasskeyChanged(
          { email: user.email, name: user.name ?? undefined },
          change,
        );
      }
    } catch (error: unknown) {
      this.logger.warn(
        `passkey ${change} notice failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }
}
