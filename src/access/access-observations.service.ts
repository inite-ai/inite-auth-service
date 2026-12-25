import { Injectable, Logger, Optional } from '@nestjs/common';
import { MetricsService } from '../common/metrics.service';
import { RedisService } from '../common/redis.service';

/**
 * The record of requests a route's declaration would refuse: one structured
 * log line (`access.would_deny`), one metric, and one counter per day, route,
 * kind of caller, client and reason, kept in Redis for the admin view.
 *
 * What is written names the kind of caller and never the caller: no subject,
 * no address, no token. A client id is the public identifier of an OAuth
 * client, cut to a short plain string.
 */
export interface WouldDeny {
  route: string;
  mode: 'observe' | 'enforce';
  /** The declaration on one line (describeAccess). */
  policy: string;
  principal: string;
  clientId: string | null;
  reason: string;
}

export interface WouldDenyRow {
  route: string;
  principal: string;
  client: string | null;
  reason: string;
  count: number;
  /** The last day (UTC) it was seen. */
  lastSeen: string;
}

const KEY_PREFIX = 'access-policy:would-deny:';
const KEEP_DAYS = 40;
/** Past this many distinct counters in one day, the client is no longer told apart. */
const MAX_FIELDS_PER_DAY = 5_000;
/** One log line per distinct refusal per minute; the counters count them all. */
const LOG_EVERY_MS = 60_000;
const MAX_LOG_KEYS = 10_000;
/** How long the counters are not written after a write failed. */
const STORE_PAUSE_MS = 30_000;

const day = (at: Date): string => at.toISOString().slice(0, 10);
const shortClient = (id: string | null): string | null =>
  id ? id.replace(/[^\w.:/-]/g, '').slice(0, 80) : null;

@Injectable()
export class AccessObservationsService {
  private readonly logger = new Logger('AccessPolicy');
  private readonly lastLogged = new Map<string, { at: number; suppressed: number }>();
  private pausedUntil = 0;
  private readonly seen = { day: '', fields: new Set<string>(), full: false };

  constructor(
    private readonly redis: RedisService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  /** Never throws and is never awaited by a request. */
  record(input: WouldDeny, now: Date = new Date()): void {
    try {
      const event = { ...input, clientId: shortClient(input.clientId) };
      this.metrics?.accessPolicyWouldDeny.inc({
        mode: event.mode,
        policy: event.policy.split(' ')[0] ?? 'unknown',
        principal: event.principal,
        reason: event.reason,
      });
      this.log(event, now.getTime());
      // After a failed write the store is left alone for a while: with it
      // down, requests must not each leave a write waiting on its timeout.
      if (now.getTime() < this.pausedUntil) return;
      void this.count(event, now).catch(() => {
        this.pausedUntil = now.getTime() + STORE_PAUSE_MS;
      });
    } catch {
      // The request this describes is not this method's to fail.
    }
  }

  private log(event: WouldDeny, now: number): void {
    const key = [event.route, event.principal, event.clientId, event.reason].join('|');
    const last = this.lastLogged.get(key);
    if (last && now - last.at < LOG_EVERY_MS) {
      last.suppressed += 1;
      return;
    }
    if (!last && this.lastLogged.size >= MAX_LOG_KEYS) this.lastLogged.clear();
    this.lastLogged.set(key, { at: now, suppressed: 0 });
    this.logger.warn(
      JSON.stringify({
        event: 'access.would_deny',
        mode: event.mode,
        route: event.route,
        policy: event.policy,
        principal: event.principal,
        client_id: event.clientId,
        reason: event.reason,
        ...(last?.suppressed ? { repeats_not_logged: last.suppressed } : {}),
      }),
    );
  }

  private async count(event: WouldDeny, now: Date): Promise<void> {
    const today = day(now);
    if (this.seen.day !== today) {
      this.seen.day = today;
      this.seen.fields = new Set();
      this.seen.full = false;
    }
    const key = `${KEY_PREFIX}${today}`;
    let field = JSON.stringify([event.route, event.principal, event.clientId, event.reason]);
    if (!this.seen.fields.has(field)) {
      // Client ids can be registered without limit; routes, kinds and reasons
      // cannot. Past the cap the client is folded into one counter.
      this.seen.full ||= (await this.redis.hashSize(key)) >= MAX_FIELDS_PER_DAY;
      if (this.seen.full) {
        field = JSON.stringify([event.route, event.principal, 'other', event.reason]);
      } else {
        this.seen.fields.add(field);
      }
    }
    await this.redis.hashIncrWithTtl(key, field, KEEP_DAYS * 86_400);
  }

  /** The counters of the last `days` days (today included), largest first. */
  async wouldDeny(days: number, now: Date = new Date()): Promise<WouldDenyRow[]> {
    const rows = new Map<string, WouldDenyRow>();
    for (let back = 0; back < days; back += 1) {
      const date = day(new Date(now.getTime() - back * 86_400_000));
      const counters = await this.redis.hashCounters(`${KEY_PREFIX}${date}`);
      for (const [field, count] of Object.entries(counters)) {
        const parts = parseField(field);
        if (!parts) continue;
        const row = rows.get(field);
        if (row) row.count += count;
        else rows.set(field, { ...parts, count, lastSeen: date });
      }
    }
    return [...rows.values()].sort((a, b) => b.count - a.count || a.route.localeCompare(b.route));
  }
}

function parseField(field: string): Omit<WouldDenyRow, 'count' | 'lastSeen'> | null {
  try {
    const parts: unknown = JSON.parse(field);
    if (!Array.isArray(parts) || parts.length !== 4) return null;
    const [route, principal, client, reason] = parts as unknown[];
    return {
      route: String(route),
      principal: String(principal),
      client: typeof client === 'string' ? client : null,
      reason: String(reason),
    };
  } catch {
    return null;
  }
}
