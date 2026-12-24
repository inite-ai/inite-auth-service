import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { ERASED_REPLAY, keptPairsIn } from '../oauth/refresh-grace';
import { isSelfRegisteredClientId } from '../oauth/oauth-scopes.registry';
import { isSuspended, softwareFingerprint } from '../oauth/client-suspension';

export interface SuspensionActor {
  /** DID of the operator, for the row and the audit trail. */
  actor: string;
  reason: string;
}

/**
 * The client kill switch: one operator action stops one piece of software
 * for everyone who connected it.
 *
 * Suspending writes the state every client-naming path reads
 * (oauth/client-suspension.ts), revokes the client's refresh tokens and
 * withdraws its unspent authorization codes. Access tokens already issued
 * run out on their own (minutes); a resource that introspects is told
 * `active: false` at once. Resuming lifts the state and nothing else: the
 * revoked tokens stay revoked, so every person signs in to the client again.
 */
@Injectable()
export class ClientSuspensionService {
  private readonly logger = new Logger(ClientSuspensionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: OAuthAuditService,
  ) {}

  async suspend(clientId: string, by: SuspensionActor) {
    const client = await this.prisma.oAuthClient.findUnique({ where: { clientId } });
    if (!client) throw new NotFoundException('OAuth client not found');
    if (isSuspended(client)) throw new ConflictException('This client is already suspended');

    const now = new Date();
    // What a registration of the same software would repeat; rows made
    // before the column existed get it here.
    const fingerprint =
      client.softwareFingerprint ??
      (isSelfRegisteredClientId(clientId) ? softwareFingerprint(client) : null);
    const [, revoked, , codes] = await this.prisma.$transaction([
      this.prisma.oAuthClient.update({
        where: { clientId },
        data: {
          suspendedAt: now,
          suspendedReason: by.reason,
          suspendedBy: by.actor,
          softwareFingerprint: fingerprint,
        },
      }),
      this.prisma.refreshToken.updateMany({
        where: { clientId, revoked: false },
        data: { revoked: true, revokedAt: now },
      }),
      // The pair a rotation kept for the reuse grace must not outlive the revoke.
      this.prisma.refreshToken.updateMany({
        where: keptPairsIn({ clientId }),
        data: ERASED_REPLAY,
      }),
      this.prisma.authorizationCode.deleteMany({ where: { clientId } }),
    ]);
    // How many other live clients say they are the same software: they are
    // not suspended by this action, and the operator should know of them.
    const sameSoftwareStillActive = await this.sameSoftwareActive(clientId, {
      softwareId: client.softwareId,
      softwareFingerprint: fingerprint,
    });

    const result = {
      clientId,
      suspendedAt: now,
      reason: by.reason,
      refreshTokensRevoked: revoked.count,
      authorizationCodesWithdrawn: codes.count,
      sameSoftwareStillActive,
    };
    await this.record('client.suspended', by, result);
    return result;
  }

  async resume(clientId: string, by: SuspensionActor) {
    const client = await this.prisma.oAuthClient.findUnique({ where: { clientId } });
    if (!client) throw new NotFoundException('OAuth client not found');
    if (!isSuspended(client)) throw new ConflictException('This client is not suspended');

    await this.prisma.oAuthClient.update({
      where: { clientId },
      data: { suspendedAt: null, suspendedReason: null, suspendedBy: null },
    });
    const result = {
      clientId,
      resumed: true,
      reason: by.reason,
      suspendedSince: client.suspendedAt,
    };
    await this.record('client.resumed', by, result);
    return result;
  }

  private async sameSoftwareActive(
    clientId: string,
    identity: { softwareId: string | null; softwareFingerprint: string | null },
  ): Promise<number> {
    const same = [
      ...(identity.softwareFingerprint
        ? [{ softwareFingerprint: identity.softwareFingerprint }]
        : []),
      ...(identity.softwareId ? [{ softwareId: identity.softwareId }] : []),
    ];
    if (same.length === 0) return 0;
    return this.prisma.oAuthClient.count({
      where: { clientId: { not: clientId }, suspendedAt: null, OR: same },
    });
  }

  /**
   * The audit row, and one log line under a stable event name. The reason is
   * the operator's own words about a client, never a secret.
   */
  private async record(
    event: 'client.suspended' | 'client.resumed',
    by: SuspensionActor,
    detail: { clientId: string } & Record<string, unknown>,
  ): Promise<void> {
    const { clientId } = detail;
    this.logger.warn(JSON.stringify({ event, clientId, actor: by.actor, reason: by.reason }));
    await this.audit.record({
      event,
      clientId,
      sub: by.actor,
      success: true,
      metadata: { ...detail, actor: by.actor },
    });
  }
}
