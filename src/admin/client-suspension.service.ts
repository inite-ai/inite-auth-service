import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { ERASED_REPLAY, keptPairsIn } from '../oauth/refresh-grace';
import { isSelfRegisteredClientId } from '../oauth/oauth-scopes.registry';
import { isSuspended, softwareFingerprint } from '../oauth/client-suspension';
import { changeWithSecurityEvents } from '../security-events/must-write';
import type { SecurityEvent } from '../security-events/catalogue';
import { SsfEmitterService } from '../ssf/ssf-emitter.service';
import { CAEP_EVENTS } from '../ssf/caep-event-types';
import { RevocationFeedService } from '../revocation/revocation-feed.service';

/** Up to this many people the operator's answer waits for the signals; past it they go on behind it. */
const SIGNALLED_BEFORE_ANSWER = 100;
const SUBJECT_PAGE = 500;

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
 * (oauth/client-suspension.ts), revokes the client's refresh tokens and its
 * agents, and withdraws its unspent authorization codes. Access tokens
 * already issued are refused by every resource server that reads the
 * revocation feed, within seconds; a resource that introspects is told
 * `active: false` at once. Every person who had a
 * session or an agent at the client is then named to the relying parties
 * (Shared Signals, CAEP session-revoked with `reason: client_suspended`), so
 * a receiver ends what it holds for them through this client without
 * waiting for a token to run out.
 *
 * Resuming lifts the state and nothing else: the revoked tokens and agents
 * stay revoked, so every person signs in to the client, and connects its
 * agents, again.
 *
 * Both are made with their security event (must-write.ts): a suspension that
 * cannot be recorded is not made, and the operator is told to try again.
 */
@Injectable()
export class ClientSuspensionService {
  private readonly logger = new Logger(ClientSuspensionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: OAuthAuditService,
    @Optional() private readonly ssf?: SsfEmitterService,
  ) {}

  // Property injection: the unit fixtures build this service without it.
  @Optional() @Inject(RevocationFeedService) private readonly feed?: RevocationFeedService;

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
    // How many other live clients say they are the same software: they are
    // not suspended by this action, and the operator should know of them.
    const sameSoftwareStillActive = await this.sameSoftwareActive(clientId, {
      softwareId: client.softwareId,
      softwareFingerprint: fingerprint,
    });
    const made = await changeWithSecurityEvents(
      this.prisma,
      async (tx) => {
        // Who is cut off: read before the rows stop saying so.
        const [sessions, agents] = [
          await tx.refreshToken.findMany({
            where: { clientId, revoked: false },
            select: { userId: true },
            distinct: ['userId'],
          }),
          await tx.agent.findMany({
            where: { clientId, revokedAt: null },
            select: { userId: true },
            distinct: ['userId'],
          }),
        ];
        const subjects = [...new Set([...sessions, ...agents].map((row) => row.userId))];
        await tx.oAuthClient.update({
          where: { clientId },
          data: {
            suspendedAt: now,
            suspendedReason: by.reason,
            suspendedBy: by.actor,
            softwareFingerprint: fingerprint,
          },
        });
        const revoked = await tx.refreshToken.updateMany({
          where: { clientId, revoked: false },
          data: { revoked: true, revokedAt: now },
        });
        // The pair a rotation kept for the reuse grace must not outlive the revoke.
        await tx.refreshToken.updateMany({ where: keptPairsIn({ clientId }), data: ERASED_REPLAY });
        const codes = await tx.authorizationCode.deleteMany({ where: { clientId } });
        // An agent is a key of its own: it outlives the refresh tokens unless revoked here.
        const agentsRevoked = await tx.agent.updateMany({
          where: { clientId, revokedAt: null },
          data: { revokedAt: now },
        });
        return {
          subjects,
          result: {
            clientId,
            suspendedAt: now,
            reason: by.reason,
            refreshTokensRevoked: revoked.count,
            authorizationCodesWithdrawn: codes.count,
            agentsRevoked: agentsRevoked.count,
            subjectsAffected: subjects.length,
            sameSoftwareStillActive,
          },
        };
      },
      (made) => this.eventOf('client.suspended', by, made.result),
    );
    const { result, subjects } = made;
    // The client's access tokens already issued: refused by the resource
    // servers from the revocation feed (revocation/revocation-feed.ts).
    await this.feed?.clientSuspended(clientId, Date.now());
    await this.record('client.suspended', by, result);
    const signalling = this.signalSubjects(subjects, { clientId, companyId: client.companyId });
    if (subjects.length <= SIGNALLED_BEFORE_ANSWER) await signalling;
    return result;
  }

  async resume(clientId: string, by: SuspensionActor) {
    const client = await this.prisma.oAuthClient.findUnique({ where: { clientId } });
    if (!client) throw new NotFoundException('OAuth client not found');
    if (!isSuspended(client)) throw new ConflictException('This client is not suspended');

    const result = {
      clientId,
      resumed: true,
      reason: by.reason,
      suspendedSince: client.suspendedAt,
    };
    await changeWithSecurityEvents(
      this.prisma,
      (tx) =>
        tx.oAuthClient.update({
          where: { clientId },
          data: { suspendedAt: null, suspendedReason: null, suspendedBy: null },
        }),
      () => this.eventOf('client.resumed', by, result),
    );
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
   * Tell the relying parties, one signal per person. They hold what this
   * server cannot end: their own session for the person. The subject is the
   * DID, the `sub` of every token; `client_id` says which software it was
   * through. After the commit, and never undoing it: a signal that cannot
   * be queued is logged. Never rejects.
   */
  private async signalSubjects(
    userIds: string[],
    client: { clientId: string; companyId: string | null },
  ): Promise<void> {
    if (!this.ssf || userIds.length === 0) return;
    let signalled = 0;
    try {
      for (let at = 0; at < userIds.length; at += SUBJECT_PAGE) {
        const users = await this.prisma.user.findMany({
          where: { id: { in: userIds.slice(at, at + SUBJECT_PAGE) } },
          select: { did: true },
        });
        for (const user of users) {
          if (!user.did) continue;
          await this.ssf.emit({
            eventType: CAEP_EVENTS.sessionRevoked,
            subject: user.did,
            companyId: client.companyId,
            claims: { reason: 'client_suspended', client_id: client.clientId },
          });
          signalled += 1;
        }
      }
    } catch (err) {
      this.logger.warn(
        `client.suspended: signalled ${signalled} of ${userIds.length} subjects of ${client.clientId}: ${(err as Error)?.message}`,
      );
    }
  }

  private eventOf(
    action: 'client.suspended' | 'client.resumed',
    by: SuspensionActor,
    detail: { clientId: string } & Record<string, unknown>,
  ): SecurityEvent {
    return {
      event: 'admin.action',
      action,
      actor: { kind: 'operator', userId: by.actor },
      clientId: detail.clientId,
      targetType: 'client',
      targetId: detail.clientId,
      details: { ...detail, actor: by.actor } as SecurityEvent['details'],
    };
  }

  /**
   * The audit-trail row, and one log line under a stable event name; the
   * security event is already written with the change. The reason is the
   * operator's own words about a client, never a secret.
   */
  private async record(
    event: 'client.suspended' | 'client.resumed',
    by: SuspensionActor,
    detail: { clientId: string } & Record<string, unknown>,
  ): Promise<void> {
    const { clientId } = detail;
    this.logger.warn(JSON.stringify({ event, clientId, actor: by.actor, reason: by.reason }));
    await this.audit.recordRow({
      event,
      clientId,
      sub: by.actor,
      success: true,
      metadata: { ...detail, actor: by.actor },
    });
  }
}
