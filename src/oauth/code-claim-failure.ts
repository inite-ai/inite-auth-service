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

type CodeStore = Pick<PrismaService, 'authorizationCode' | 'refreshToken' | 'user'>;

/** The one write of the revocation feed a replay makes (revocation/revocation-feed.service.ts). */
export interface ReplayFeed {
  tokensEnded(did: string | null | undefined): Promise<boolean>;
}

/**
 * What `expiresAt` of a code says once the code was presented a second time.
 * The redemption that won the claim may still be issuing its tokens then,
 * and whatever it has not written yet a revoke cannot reach: it reads this
 * once it is done, and ends what it issued itself (refuseReplayedRedemption).
 */
const REPLAYED_AT = new Date(0);

const replayed = (
  reason: RefusalReason,
  row: AuthorizationCode | null,
  ended?: { accessTokensEnded: boolean },
) =>
  tokenRefusal(new BadRequestException('Invalid or expired authorization code'), {
    reason,
    userId: row?.userId,
    ...(ended ? { details: { familyRevoked: true, ...ended } } : {}),
  });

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
 * and was already used, treat it as replay (RFC 6819 §4.4.1.1, RFC 9700
 * §2.1.1: "revoke all tokens previously issued based on that authorization
 * code"). Always throws — the caller's claim did not win the atomic UPDATE.
 */
export async function refuseUnclaimedCode(
  prisma: CodeStore,
  asked: PresentedCode,
  feed?: ReplayFeed,
): Promise<never> {
  const row = await prisma.authorizationCode.findUnique({ where: { code: asked.code } });
  const reason = claimFailure(row, asked);
  if (!row || reason !== 'code_replay') throw replayed(reason, row);
  // First, so that a redemption still in flight finds it whatever it has
  // written by the time the revoke below runs.
  await prisma.authorizationCode.updateMany({
    where: { code: asked.code, used: true },
    data: { expiresAt: REPLAYED_AT },
  });
  throw replayed(reason, row, await endReplayedGrant(prisma, row, feed));
}

/**
 * The last step of a redemption, after its tokens exist: if the same code
 * was presented again meanwhile, the tokens just issued are ended like any
 * others of the grant and the redemption is refused. Of two requests that
 * arrive together with one code, neither leaves with a token that works.
 */
export async function refuseReplayedRedemption(
  prisma: CodeStore,
  code: string,
  feed?: ReplayFeed,
): Promise<void> {
  const row = await prisma.authorizationCode.findUnique({ where: { code } });
  if (!row || row.expiresAt.getTime() !== REPLAYED_AT.getTime()) return;
  throw replayed('code_replay', row, await endReplayedGrant(prisma, row, feed));
}

/**
 * What the first redemption issued is ended: the refresh-token family of the
 * code's user and client, and the access tokens, which are signed and cannot
 * be recalled, through the revocation feed. The feed names a subject or a
 * client, never one grant, so the mark is the account's: every access token
 * it holds so far is refused by the resource servers, and its other
 * applications get a new one from their own refresh tokens, which stand.
 */
async function endReplayedGrant(
  prisma: CodeStore,
  row: AuthorizationCode,
  feed: ReplayFeed | undefined,
): Promise<{ accessTokensEnded: boolean }> {
  logger.warn(
    `Authorization code replay detected — revoking refresh-token family for user=${row.userId} client=${row.clientId}`,
  );
  const family = { userId: row.userId, clientId: row.clientId };
  await prisma.refreshToken.updateMany({
    where: { ...family, revoked: false },
    data: { revoked: true, revokedAt: new Date() },
  });
  await prisma.refreshToken.updateMany({ where: keptPairsIn(family), data: ERASED_REPLAY });
  if (!feed) return { accessTokensEnded: false };
  const user = await prisma.user.findUnique({ where: { id: row.userId }, select: { did: true } });
  return { accessTokensEnded: await feed.tokensEnded(user?.did) };
}
