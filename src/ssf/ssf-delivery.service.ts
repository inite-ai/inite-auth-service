import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { SetPushService } from './set-push.service';

/**
 * Poll-based delivery (RFC 8936) and the push retry drain. Poll returns pending
 * SETs for a stream and acks the ones the receiver confirms; the cron drain
 * re-attempts failed push deliveries whose backoff has elapsed.
 */
@Injectable()
export class SsfDeliveryService {
  private readonly logger = new Logger(SsfDeliveryService.name);
  private static readonly MAX_ATTEMPTS = 5;
  /** How long one drain holds a delivery it took: longer than a push may last. */
  private static readonly CLAIM_MS = 2 * 60_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: SetPushService,
  ) {}

  /** RFC 8936: return pending SETs (keyed by jti) and ack the given jtis. */
  async poll(streamDbId: string, acks: string[], maxEvents: number): Promise<Record<string, string>> {
    if (acks.length > 0) {
      await this.prisma.setDelivery.updateMany({
        where: { streamId: streamDbId, jti: { in: acks } },
        data: { status: 'acked', deliveredAt: new Date() },
      });
    }
    const pending = await this.prisma.setDelivery.findMany({
      where: { streamId: streamDbId, status: { in: ['pending', 'failed'] } },
      take: Math.min(Math.max(maxEvents, 1), 100),
      orderBy: { createdAt: 'asc' },
    });
    const out: Record<string, string> = {};
    for (const d of pending) out[d.jti] = d.setJwt;
    return out;
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async drainFailedPush(): Promise<void> {
    const due = await this.prisma.setDelivery.findMany({
      where: { status: 'failed', nextAttemptAt: { lte: new Date() }, attempts: { lt: SsfDeliveryService.MAX_ATTEMPTS } },
      include: { stream: true },
      take: 100,
    });
    for (const d of due) {
      if (d.stream.deliveryMethod !== 'push' || !d.stream.pushEndpointUrl) continue;
      // Two instances run this drain at once while a deploy swaps containers
      // (docs/DEPLOY.md). The one that moves nextAttemptAt from the value it
      // read sends the SET; the other finds nothing to move and skips it.
      const claimed = await this.prisma.setDelivery.updateMany({
        where: { id: d.id, status: 'failed', nextAttemptAt: d.nextAttemptAt },
        data: { nextAttemptAt: new Date(Date.now() + SsfDeliveryService.CLAIM_MS) },
      });
      if (claimed.count !== 1) continue;
      await this.push.deliver({ deliveryId: d.id, url: d.stream.pushEndpointUrl, authHeader: d.stream.pushAuthHeader, setJwt: d.setJwt });
    }
    if (due.length > 0) this.logger.log(`Retried ${due.length} failed SET push(es)`);
  }
}
