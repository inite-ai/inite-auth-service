import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Access } from '../access/access.decorator';
import { AdminGuard } from '../auth/guards/admin.guard';
import { SuperadminGuard } from '../auth/guards/superadmin.guard';
import { durationSeconds } from '../oauth/token-expiry';
import { NEW_ACCOUNT_SECONDS } from '../security-events/alert-rules';
import type { BurstScope } from '../security-events/contracts/bursts';
import { SecurityBurstsStore } from '../security-events/security-bursts.store';
import type { SecurityBurstsQuery } from './dto/security-bursts-query';

const MINUTE = 60;
const DAY = 86_400;
const DEFAULT_WINDOW = 3600;
/** The longest window a burst question may walk: the query reads every row of it. */
const MAX_WINDOW = 7 * DAY;
const MAX_NEW_ACCOUNT_AGE = 30 * DAY;
const MAX_LIMIT = 100;
const BREAKDOWN_LIMIT = 200;

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 40) : undefined;

/** A duration within bounds, or the default when none was given. Anything else is a 400. */
function seconds(value: unknown, name: string, bounds: { fallback: number; max: number }): number {
  const raw = text(value);
  if (!raw) return bounds.fallback;
  const parsed = durationSeconds(raw);
  if (parsed === null || parsed < MINUTE || parsed > bounds.max) {
    throw new BadRequestException(
      `${name} is a duration between 1m and ${bounds.max / DAY}d, such as 10m, 1h or 1d`,
    );
  }
  return parsed;
}

/** A whole number within bounds, or the default when none was given. Anything else is a 400. */
function whole(value: unknown, name: string, bounds: { fallback: number; max: number }): number {
  const raw = text(value);
  if (!raw) return bounds.fallback;
  const parsed = /^\d{1,7}$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  if (!(parsed >= 1 && parsed <= bounds.max)) {
    throw new BadRequestException(`${name} is a whole number from 1 to ${bounds.max}`);
  }
  return parsed;
}

function scopeOf(q: SecurityBurstsQuery, minFallback: number, now: Date): BurstScope {
  const window = seconds(q.window, 'window', { fallback: DEFAULT_WINDOW, max: MAX_WINDOW });
  return {
    since: new Date(now.getTime() - window * 1000),
    limit: whole(q.limit, 'limit', { fallback: 20, max: MAX_LIMIT }),
    min: whole(q.min, 'min', { fallback: minFallback, max: 1_000_000 }),
  };
}

/**
 * What an operator asks while attempts arrive in a wave: where the refused
 * ones come from, which mailbox many addresses are trying, which new account
 * signs in from many places, which existing account is being refused, and at
 * which door for which reason. Platform operators only, as the events
 * themselves (security-events-admin.controller.ts): the rows name accounts
 * and addresses of every tenant.
 *
 * Read-only. A mailbox is named by its keyed hash and its domain, never by
 * its address; an account by its id.
 */
@ApiTags('admin')
@Access.operator('platform')
@Controller({ path: 'admin/security-events/bursts', version: '1' })
@UseGuards(AdminGuard, SuperadminGuard)
export class SecurityBurstsAdminController {
  constructor(private readonly bursts: SecurityBurstsStore) {}

  @Get('sources')
  @ApiOperation({ summary: 'Networks or addresses by refused attempts in a window' })
  async sources(@Query() q: SecurityBurstsQuery) {
    const by = text(q.by) ?? 'network';
    if (by !== 'network' && by !== 'address') {
      throw new BadRequestException('by is network or address');
    }
    const scope = scopeOf(q, 1, new Date());
    return { since: scope.since, by, rows: await this.bursts.sources(by, scope) };
  }

  @Get('mailboxes')
  @ApiOperation({ summary: 'Mailboxes (keyed hash and domain) tried from several addresses' })
  async mailboxes(@Query() q: SecurityBurstsQuery) {
    const scope = scopeOf(q, 2, new Date());
    return { since: scope.since, rows: await this.bursts.mailboxes(scope) };
  }

  @Get('new-accounts')
  @ApiOperation({ summary: 'Accounts created lately that signed in from several addresses' })
  async newAccounts(@Query() q: SecurityBurstsQuery) {
    const now = new Date();
    const scope = scopeOf(q, 2, now);
    const age = seconds(q.age, 'age', { fallback: NEW_ACCOUNT_SECONDS, max: MAX_NEW_ACCOUNT_AGE });
    const createdSince = new Date(now.getTime() - age * 1000);
    return {
      since: scope.since,
      createdSince,
      rows: await this.bursts.newAccounts({ ...scope, createdSince }),
    };
  }

  @Get('accounts')
  @ApiOperation({ summary: 'Existing accounts by the attempts on them that were refused' })
  async accounts(@Query() q: SecurityBurstsQuery) {
    const scope = scopeOf(q, 1, new Date());
    return { since: scope.since, rows: await this.bursts.accounts(scope) };
  }

  @Get('breakdown')
  @ApiOperation({ summary: 'Refusals by event, door and reason, and the sign-ups of the window' })
  async breakdown(@Query() q: SecurityBurstsQuery) {
    const { since } = scopeOf(q, 1, new Date());
    const [rows, signups] = await Promise.all([
      this.bursts.breakdown({ since, limit: BREAKDOWN_LIMIT }),
      this.bursts.signups(since),
    ]);
    return { since, signups, rows };
  }
}
