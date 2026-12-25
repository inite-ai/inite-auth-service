import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VOLUME_EVENT_NAMES, type SecurityEventRecord } from './catalogue';
import type { SecurityEventFilters } from './contracts/security-event-filters';

const MAX_PAGE_SIZE = 200;

function whereOf(filters: SecurityEventFilters): Prisma.SecurityEventWhereInput {
  const and: Prisma.SecurityEventWhereInput[] = [];
  if (filters.event) and.push({ event: filters.event });
  if (filters.door) and.push({ door: filters.door });
  if (filters.outcome) and.push({ outcome: filters.outcome });
  if (filters.clientId) {
    and.push({ OR: [{ clientId: filters.clientId }, { actorClientId: filters.clientId }] });
  }
  if (filters.userId) {
    and.push({
      OR: [
        { subjectUserId: filters.userId },
        { actorUserId: filters.userId },
        { onBehalfOfUserId: filters.userId },
      ],
    });
  }
  if (filters.since) and.push({ ts: { gte: filters.since } });
  if (filters.until) and.push({ ts: { lte: filters.until } });
  return and.length > 0 ? { AND: and } : {};
}

/** A record as the row Prisma inserts: an absent `details` is SQL NULL, not JSON null. */
export function securityEventRow(record: SecurityEventRecord): Prisma.SecurityEventCreateInput {
  return {
    ...record,
    details: record.details === null ? Prisma.DbNull : (record.details as Prisma.InputJsonValue),
  };
}

/** The `security_events` table: rows go in, are read by an operator, and age out. */
@Injectable()
export class SecurityEventsStore {
  constructor(private readonly prisma: PrismaService) {}

  async insert(record: SecurityEventRecord): Promise<void> {
    await this.prisma.securityEvent.create({ data: securityEventRow(record) });
  }

  /** Newest first, at most 200 a page. The id is a 64-bit number, returned as text. */
  async list(filters: SecurityEventFilters) {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), MAX_PAGE_SIZE);
    const where = whereOf(filters);
    const [rows, total] = await Promise.all([
      this.prisma.securityEvent.findMany({
        where,
        orderBy: [{ ts: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.securityEvent.count({ where }),
    ]);
    return {
      rows: rows.map((row) => ({ ...row, id: row.id.toString() })),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    };
  }

  /**
   * Remove what is older than its class is kept for (catalogue.ts): `volume`
   * events (sign-ins, tokens, refusals) and everything else each have a
   * cutoff. Both cutoffs are always given: there is no call that removes
   * rows without one.
   */
  async prune(cutoffs: {
    change: Date;
    volume: Date;
  }): Promise<{ change: number; volume: number }> {
    const volume = await this.prisma.securityEvent.deleteMany({
      where: { ts: { lt: cutoffs.volume }, event: { in: VOLUME_EVENT_NAMES } },
    });
    const change = await this.prisma.securityEvent.deleteMany({
      where: { ts: { lt: cutoffs.change }, event: { notIn: VOLUME_EVENT_NAMES } },
    });
    return { change: change.count, volume: volume.count };
  }
}
