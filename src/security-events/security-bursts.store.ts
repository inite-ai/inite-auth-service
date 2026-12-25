import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ATTEMPT_EVENT_NAMES,
  REFUSAL_EVENT_NAMES,
  REFUSED_ATTEMPT_EVENT_NAMES,
} from './catalogue';
import type {
  AccountAdminRefusals,
  AccountLimitHits,
  AccountRefusals,
  BurstScope,
  MailboxBurst,
  NewAccountBurst,
  RefusalBreakdown,
  SignupBurst,
  SourceBurst,
} from './contracts/bursts';

/**
 * One client address as it is counted: an IPv4 address is itself, an IPv6
 * one is its /64 (`ipNet`), since a device changes its address inside a /64
 * by itself.
 */
const address = (alias = ''): Prisma.Sql => {
  const at = Prisma.raw(alias ? `${alias}.` : '');
  return Prisma.sql`CASE WHEN position(':' in ${at}ip) > 0 THEN ${at}"ipNet" ELSE ${at}ip END`;
};

const names = (events: readonly string[]): Prisma.Sql => Prisma.join([...events]);

/** A sign-up refusal is also written when an address is changed or first proven: those are not sign-ups. */
const NOT_A_SIGNUP_DOOR = ['email-change', 'password-reset'];

/**
 * The questions an operator asks of `security_events` while something is
 * going on: where refused attempts come from, which mailbox many addresses
 * are trying, which new account signs in from many places, which existing
 * account is being refused, and at which door for which reason.
 *
 * Every query is bounded by time and names its events, so it walks
 * `security_events_event_ts_idx` (or `security_events_ts_idx`) over the
 * window and nothing else; the grouping happens on those rows. The window is
 * capped by the caller (admin/security-bursts-admin.controller.ts).
 */
@Injectable()
export class SecurityBurstsStore {
  constructor(private readonly prisma: PrismaService) {}

  /** Networks, or single addresses, by the attempts from them that were refused. */
  sources(by: 'network' | 'address', scope: BurstScope): Promise<SourceBurst[]> {
    const column = Prisma.raw(by === 'network' ? '"ipNet"' : 'ip');
    return this.prisma.$queryRaw<SourceBurst[]>(Prisma.sql`
      SELECT ${column} AS "source",
             count(*)::int AS "refused",
             count(DISTINCT ${address()})::int AS "addresses",
             count(DISTINCT details->>'identifierHash')::int AS "identifiers",
             count(DISTINCT "subjectUserId")::int AS "accounts",
             max(ts) AS "lastAt"
        FROM security_events
       WHERE ts >= ${scope.since}
         AND event IN (${names(REFUSED_ATTEMPT_EVENT_NAMES)})
         AND ${column} IS NOT NULL
       GROUP BY 1
      HAVING count(*) >= ${scope.min}
       ORDER BY 2 DESC, 1
       LIMIT ${scope.limit}`);
  }

  /** Mailboxes and wallets, by the distinct addresses that tried them, let through or not. */
  mailboxes(scope: BurstScope): Promise<MailboxBurst[]> {
    return this.prisma.$queryRaw<MailboxBurst[]>(Prisma.sql`
      SELECT details->>'identifierHash' AS "identifierHash",
             max(details->>'identifierKind') AS "identifierKind",
             max(details->>'emailDomain') AS "emailDomain",
             max("subjectUserId") AS "subjectUserId",
             count(DISTINCT ${address()})::int AS "addresses",
             count(DISTINCT "ipNet")::int AS "networks",
             count(*)::int AS "attempts",
             (count(*) FILTER (WHERE outcome <> 'success'))::int AS "refused",
             max(ts) AS "lastAt"
        FROM security_events
       WHERE ts >= ${scope.since}
         AND event IN (${names(ATTEMPT_EVENT_NAMES)})
         AND details->>'identifierHash' IS NOT NULL
         AND ip IS NOT NULL
       GROUP BY 1
      HAVING count(DISTINCT ${address()}) >= ${scope.min}
       ORDER BY 5 DESC, 7 DESC, 1
       LIMIT ${scope.limit}`);
  }

  /** Accounts created at or after `createdSince`, by the distinct addresses they signed in from. */
  newAccounts(scope: BurstScope & { createdSince: Date }): Promise<NewAccountBurst[]> {
    return this.prisma.$queryRaw<NewAccountBurst[]>(Prisma.sql`
      SELECT s."subjectUserId" AS "subjectUserId",
             min(c."createdAt") AS "createdAt",
             count(DISTINCT ${address('s')})::int AS "addresses",
             count(DISTINCT s."ipNet")::int AS "networks",
             count(*)::int AS "signIns",
             max(s.ts) AS "lastAt"
        FROM security_events s
        JOIN (SELECT "subjectUserId", min(ts) AS "createdAt"
                FROM security_events
               WHERE event = 'account.created'
                 AND ts >= ${scope.createdSince}
                 AND "subjectUserId" IS NOT NULL
               GROUP BY 1) c ON c."subjectUserId" = s."subjectUserId"
       WHERE s.event = 'signin.succeeded'
         AND s.ts >= ${scope.since}
         AND s.ip IS NOT NULL
       GROUP BY 1
      HAVING count(DISTINCT ${address('s')}) >= ${scope.min}
       ORDER BY 3 DESC, 5 DESC, 1
       LIMIT ${scope.limit}`);
  }

  /** Existing accounts, by the attempts on them that were refused. */
  accounts(scope: BurstScope): Promise<AccountRefusals[]> {
    return this.prisma.$queryRaw<AccountRefusals[]>(Prisma.sql`
      SELECT "subjectUserId" AS "subjectUserId",
             count(*)::int AS "refused",
             count(DISTINCT ${address()})::int AS "addresses",
             count(DISTINCT "ipNet")::int AS "networks",
             coalesce(array_agg(DISTINCT door) FILTER (WHERE door IS NOT NULL), '{}') AS "doors",
             coalesce(array_agg(DISTINCT reason) FILTER (WHERE reason IS NOT NULL), '{}') AS "reasons",
             max(ts) AS "lastAt"
        FROM security_events
       WHERE ts >= ${scope.since}
         AND event IN (${names(REFUSED_ATTEMPT_EVENT_NAMES)})
         AND "subjectUserId" IS NOT NULL
       GROUP BY 1
      HAVING count(*) >= ${scope.min}
       ORDER BY 2 DESC, 1
       LIMIT ${scope.limit}`);
  }

  /**
   * Signed-in accounts, by the times a limit of `buckets` refused a request
   * the account made itself (`actorUserId`): nobody else can add to the count.
   */
  limitHits(scope: BurstScope & { buckets: readonly string[] }): Promise<AccountLimitHits[]> {
    if (scope.buckets.length === 0) return Promise.resolve([]);
    return this.prisma.$queryRaw<AccountLimitHits[]>(Prisma.sql`
      SELECT "actorUserId" AS "subjectUserId",
             count(*)::int AS "refused",
             count(DISTINCT ${address()})::int AS "addresses",
             coalesce(array_agg(DISTINCT details->>'bucket'), '{}') AS "buckets",
             max(ts) AS "lastAt"
        FROM security_events
       WHERE ts >= ${scope.since}
         AND event = 'rate_limit.hit'
         AND "actorKind" = 'person'
         AND "actorUserId" IS NOT NULL
         AND details->>'bucket' IN (${names(scope.buckets)})
       GROUP BY 1
      HAVING count(*) >= ${scope.min}
       ORDER BY 2 DESC, 1
       LIMIT ${scope.limit}`);
  }

  /**
   * Signed-in accounts, by the times a guard refused a request the account
   * made itself (`actorUserId`) on the admin routes. `probes` are left out
   * of the count; an account is returned at `min` refusals, or at one on a
   * route of `writes`. Only a bearer of the account's own first-party token
   * reaches these guards: nobody else can add to the count.
   */
  adminRefusals(
    scope: BurstScope & { like: string; probes: readonly string[]; writes: readonly string[] },
  ): Promise<AccountAdminRefusals[]> {
    const route = Prisma.sql`details->>'route'`;
    const counted = Prisma.sql`count(*) FILTER (WHERE ${route} NOT IN (${names(scope.probes)}))`;
    const written = Prisma.sql`count(*) FILTER (WHERE ${route} IN (${names(scope.writes)}))`;
    return this.prisma.$queryRaw<AccountAdminRefusals[]>(Prisma.sql`
      SELECT "actorUserId" AS "subjectUserId",
             (${counted})::int AS "refused",
             (${written})::int AS "privilegedWrites",
             count(DISTINCT ${address()})::int AS "addresses",
             coalesce(array_agg(DISTINCT ${route}), '{}') AS "routes",
             max(ts) AS "lastAt"
        FROM security_events
       WHERE ts >= ${scope.since}
         AND event = 'policy.refused'
         AND "actorKind" = 'person'
         AND "actorUserId" IS NOT NULL
         AND ${route} LIKE ${scope.like}
       GROUP BY 1
      HAVING ${counted} >= ${scope.min} OR ${written} >= 1
       ORDER BY 3 DESC, 2 DESC, 1
       LIMIT ${scope.limit}`);
  }

  /** Every refusal and failure of the window, by event, door and reason. */
  breakdown(scope: Pick<BurstScope, 'since' | 'limit'>): Promise<RefusalBreakdown[]> {
    return this.prisma.$queryRaw<RefusalBreakdown[]>(Prisma.sql`
      SELECT event AS "event", door AS "door", reason AS "reason",
             count(*)::int AS "refused",
             count(DISTINCT ${address()})::int AS "addresses",
             count(DISTINCT "ipNet")::int AS "networks"
        FROM security_events
       WHERE ts >= ${scope.since}
         AND event IN (${names(REFUSAL_EVENT_NAMES)})
       GROUP BY 1, 2, 3
       ORDER BY 4 DESC, 1, 2, 3
       LIMIT ${scope.limit}`);
  }

  /** The sign-ups of everyone together since a moment: how many addresses they came from. */
  async signups(since: Date): Promise<SignupBurst> {
    const [row] = await this.prisma.$queryRaw<SignupBurst[]>(Prisma.sql`
      SELECT count(DISTINCT ${address()})::int AS "addresses",
             count(DISTINCT "ipNet")::int AS "networks",
             count(*)::int AS "attempts",
             (count(*) FILTER (WHERE event = 'account.created'))::int AS "created"
        FROM security_events
       WHERE ts >= ${since}
         AND event IN ('account.created', 'signup.refused')
         AND ip IS NOT NULL
         AND (door IS NULL OR door NOT IN (${names(NOT_A_SIGNUP_DOOR)}))`);
    return row ?? { addresses: 0, networks: 0, attempts: 0, created: 0 };
  }
}
