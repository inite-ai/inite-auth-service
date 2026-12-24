import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Access } from '../access/access.decorator';
import { AdminGuard } from '../auth/guards/admin.guard';
import { SuperadminGuard } from '../auth/guards/superadmin.guard';
import type { SecurityEventOutcome } from '../security-events/catalogue';
import type { SecurityEventFilters } from '../security-events/contracts/security-event-filters';
import { SecurityEventsStore } from '../security-events/security-events.store';
import type { SecurityEventsQuery } from './dto/security-events-query';

const OUTCOMES: readonly SecurityEventOutcome[] = ['success', 'failure', 'refused'];

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : undefined;

function when(value: unknown, name: string): Date | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw new BadRequestException(`${name} is not a date`);
  return date;
}

function count(value: unknown): number | undefined {
  const n = Number.parseInt(text(value) ?? '', 10);
  return Number.isFinite(n) ? n : undefined;
}

function outcomeOf(value: unknown): SecurityEventOutcome | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  if (!OUTCOMES.includes(raw as SecurityEventOutcome)) {
    throw new BadRequestException(`outcome is one of ${OUTCOMES.join(', ')}`);
  }
  return raw as SecurityEventOutcome;
}

/**
 * Recent security events, for platform operators only: the rows name every
 * account and client of every tenant, so a tenant admin is not admitted
 * (SuperadminGuard), and neither is a token made for another resource
 * (AdminGuard).
 */
@ApiTags('admin')
@Access.operator('platform')
@Controller({ path: 'admin/security-events', version: '1' })
@UseGuards(AdminGuard, SuperadminGuard)
export class SecurityEventsAdminController {
  constructor(private readonly store: SecurityEventsStore) {}

  @Get()
  @ApiOperation({
    summary:
      'Recent security events, newest first, filtered by door, client, account, outcome and time',
  })
  async list(@Query() q: SecurityEventsQuery) {
    const filters: SecurityEventFilters = {
      event: text(q.event),
      door: text(q.door),
      clientId: text(q.clientId),
      userId: text(q.userId),
      outcome: outcomeOf(q.outcome),
      since: when(q.since, 'since'),
      until: when(q.until, 'until'),
      page: count(q.page),
      limit: count(q.limit),
    };
    return this.store.list(filters);
  }
}
