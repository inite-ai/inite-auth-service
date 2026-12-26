import { BadRequestException, Logger } from '@nestjs/common';
import type { AuthorizationCode } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { RefusalReason } from '../common/problem/refusal-reasons';
import { tokenRefusal } from '../security-events/token-refusal';
import { ERASED_REPLAY, keptPairsIn } from './refresh-grace';

const logger = new Logger('OAuthService');

/** The code as the token request presented it. */
export interface PresentedCode {
  code: string;
  clientId: string;
  redirectUri: string;
}

type CodeStore = Pick<PrismaService, 'authorizationCode' | 'refreshToken'>;

/**
 * Why the atomic claim of a code did not win, read from the row afterwards.
 * The caller is told one thing for all of them; the reason is the security
 * event's (security-events/token-refusal.ts).
 */
function claimFailure(row: AuthorizationCode | null, asked: PresentedCode): RefusalReason {
  if (!row) return 'invalid_grant';
  if (row.used) return 'code_replay';
  if (row.clientId !== asked.clientId) return 'client_mismatch';
  if (row.redirectUri !== asked.redirectUri) return 'redirect_mismatch';
  if (row.expiresAt <= new Date()) return 'code_expired';
  return 'invalid_grant';
}

/**
 * Code-claim failed (already used / expired / unknown). If the code exists
 * and was already used, treat it as replay and revoke the refresh-token
 * family issued from that code's user+client (RFC 6819 §4.4.1.1). Always
 * throws — the caller's claim did not win the atomic UPDATE.
 */
export async function refuseUnclaimedCode(prisma: CodeStore, asked: PresentedCode): Promise<never> {
  const row = await prisma.authorizationCode.findUnique({ where: { code: asked.code } });
  const reason = claimFailure(row, asked);
  if (row && reason === 'code_replay') {
    logger.warn(
      `Authorization code replay detected — revoking refresh-token family for user=${row.userId} client=${row.clientId}`,
    );
    const family = { userId: row.userId, clientId: row.clientId };
    await prisma.refreshToken.updateMany({
      where: { ...family, revoked: false },
      data: { revoked: true, revokedAt: new Date() },
    });
    await prisma.refreshToken.updateMany({ where: keptPairsIn(family), data: ERASED_REPLAY });
  }
  throw tokenRefusal(new BadRequestException('Invalid or expired authorization code'), {
    reason,
    userId: row?.userId,
    ...(reason === 'code_replay' ? { details: { familyRevoked: true } } : {}),
  });
}
