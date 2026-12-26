import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis.service';
import { SettingsService } from '../common/settings/settings.service';
import {
  revocationFailClosedAfterSeconds,
  revocationPollSeconds,
} from '../common/settings/revocation-settings';
import {
  entryOf,
  memberOf,
  nbfClosing,
  nbfContinuing,
  readCursor,
  writeCursor,
  type RevocationEntry,
  type RevocationKind,
  type RevocationPage,
  type RevocationReason,
  type StoredMark,
} from './revocation-feed';

const KEYS = {
  epoch: 'revocation:feed:epoch',
  seq: 'revocation:feed:seq',
  index: 'revocation:feed:index',
  values: 'revocation:feed:values',
} as const;

/**
 * How long an entry is kept: as long as a browser session can be cut
 * (auth/session/session-cutoff.ts). The longest thing a resource server may
 * hold from one sign-in without coming back here is far shorter.
 */
const KEEP_SECONDS = 400 * 24 * 60 * 60;
const PAGE = 2000;
/** A state somebody wrote straight into the database is picked up when it is this old. */
const RECONCILE_SETTLE_MS = 30_000;
const RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The revocation feed's store (revocation-feed.ts says what the feed is).
 *
 * The list lives in Redis beside the session cutoffs. What it holds can be
 * rebuilt from the database for the two states that last (a disabled account,
 * a suspended client), and it is: when the list is found empty of its epoch,
 * and once a minute for a state that appeared without passing through
 * AccountStateService or ClientSuspensionService. Writing never throws: the
 * change of state it follows has already been made and must stand.
 */
@Injectable()
export class RevocationFeedService {
  private readonly logger = new Logger(RevocationFeedService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
    @Optional() private readonly settings?: SettingsService,
  ) {}

  /** Every token of the account is refused from now on. */
  accountDisabled(did: string | null | undefined, nowMs = Date.now()): Promise<boolean> {
    return this.mark('sub', did, { nbf: nbfClosing(nowMs), reason: 'account_disabled', at: nowMs });
  }

  /** Every token the account holds so far is refused; the next sign-in is not. */
  sessionsEnded(did: string | null | undefined, nowMs = Date.now()): Promise<boolean> {
    return this.mark('sub', did, {
      nbf: nbfContinuing(nowMs),
      reason: 'sessions_ended',
      at: nowMs,
    });
  }

  /**
   * Every token the account holds so far is refused, the ones signed this
   * second included; the sign-in that follows is not. For a grant that was
   * presented twice (a replayed authorization code): an entry names a subject
   * or a client and nothing narrower, so the account's tokens so far are the
   * smallest set the feed can name that holds the ones issued from that grant.
   */
  tokensEnded(did: string | null | undefined, nowMs = Date.now()): Promise<boolean> {
    return this.mark('sub', did, { nbf: nbfClosing(nowMs), reason: 'sessions_ended', at: nowMs });
  }

  /**
   * The `nbf` the list holds for a subject or a client, or null: for this
   * server's own reading of a token it signed (the reader's rule, `iat < nbf`).
   * Throws when the list cannot be read, so that the caller decides.
   */
  async notBefore(kind: RevocationKind, id: string): Promise<number | null> {
    const entry = entryOf(memberOf(kind, id), await this.redis.changeValue(KEYS, memberOf(kind, id)));
    return entry ? entry.nbf : null;
  }

  /** Every token issued to the client, or acted on by it, is refused from now on. */
  clientSuspended(clientId: string, nowMs = Date.now()): Promise<boolean> {
    return this.mark('client', clientId, {
      nbf: nbfClosing(nowMs),
      reason: 'client_suspended',
      at: nowMs,
    });
  }

  private async mark(
    kind: RevocationKind,
    id: string | null | undefined,
    mark: StoredMark,
  ): Promise<boolean> {
    if (!id) return false;
    try {
      await this.epoch();
      await this.append(kind, id, mark);
      return true;
    } catch (err) {
      // Loud: until the next reconcile this change reaches no resource server.
      this.logger.error(`revocation feed not written (${mark.reason}): ${(err as Error)?.message}`);
      return false;
    }
  }

  private append(kind: RevocationKind, id: string, mark: StoredMark): Promise<number> {
    return this.redis.changeAppend(KEYS, {
      member: memberOf(kind, id),
      nbf: mark.nbf,
      value: { reason: mark.reason, at: mark.at },
    });
  }

  /** One page of the feed after `since`; from the start for no cursor or another epoch's. */
  async read(since?: string): Promise<RevocationPage> {
    const epoch = await this.epoch();
    const after = readCursor(since, epoch);
    const rows = await this.redis.changesAfter(KEYS, { after, limit: PAGE });
    const entries = rows
      .map((row) => entryOf(row.member, row.value))
      .filter((entry): entry is RevocationEntry => entry !== null);
    const last = rows.length > 0 ? rows[rows.length - 1]!.seq : after;
    return {
      epoch,
      cursor: writeCursor(epoch, last),
      reset: after === 0,
      more: rows.length === PAGE,
      poll_seconds: revocationPollSeconds(this.settings),
      fail_closed_after_seconds: revocationFailClosedAfterSeconds(this.settings),
      entries,
    };
  }

  /**
   * The list's epoch. A list without one is new or was lost with its Redis:
   * whoever names the epoch also writes back the states the database holds.
   */
  private async epoch(): Promise<string> {
    const known = await this.redis.get(KEYS.epoch);
    if (known) return known;
    const fresh = randomBytes(9).toString('base64url');
    const created = await this.redis.setIfAbsent(KEYS.epoch, fresh, KEEP_SECONDS);
    if (!created) return (await this.redis.get(KEYS.epoch)) ?? fresh;
    const written = await this.fromDatabase({ since: null, onlyMissing: false });
    this.logger.warn(
      `revocation feed rebuilt from the database: ${written} entries, epoch ${fresh}`,
    );
    return fresh;
  }

  /**
   * Disabled accounts and suspended clients as the database holds them, into
   * the list. Their tokens are refused as of now: nothing was issued to them
   * since the state was set, whoever set it.
   */
  private async fromDatabase(scope: { since: Date | null; onlyMissing: boolean }): Promise<number> {
    const nowMs = Date.now();
    const range = scope.since
      ? { gte: scope.since, lte: new Date(nowMs - RECONCILE_SETTLE_MS) }
      : { not: null };
    const [users, clients] = await Promise.all([
      this.prisma.user.findMany({ where: { disabledAt: range }, select: { did: true } }),
      this.prisma.oAuthClient.findMany({
        where: { suspendedAt: range },
        select: { clientId: true },
      }),
    ]);
    const marks: Array<[RevocationKind, string | null, RevocationReason]> = [
      ...users.map((u): [RevocationKind, string | null, RevocationReason] => [
        'sub',
        u.did,
        'account_disabled',
      ]),
      ...clients.map((c): [RevocationKind, string | null, RevocationReason] => [
        'client',
        c.clientId,
        'client_suspended',
      ]),
    ];
    let written = 0;
    for (const [kind, id, reason] of marks) {
      if (!id) continue;
      if (scope.onlyMissing && (await this.redis.changeHas(KEYS, memberOf(kind, id)))) continue;
      await this.append(kind, id, { nbf: nbfClosing(nowMs), reason, at: nowMs });
      written += 1;
    }
    return written;
  }

  /**
   * A state set in the last day that the list does not hold was not set by
   * the code that writes the list (a row edited by hand). The list takes it;
   * the rest of what that code does (refresh tokens, agents, browser
   * sessions, the security event) is `account.js signal` (docs/ACCOUNT-STATE.md).
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async reconcile(): Promise<number> {
    try {
      await this.epoch();
      const written = await this.fromDatabase({
        since: new Date(Date.now() - RECONCILE_WINDOW_MS),
        onlyMissing: true,
      });
      if (written > 0) {
        this.logger.warn(
          `revocation feed: ${written} disabled account(s) or suspended client(s) were not in the list; ` +
            'the state was set outside the admin API and the CLI',
        );
      }
      return written;
    } catch (err) {
      this.logger.warn(`revocation feed reconcile failed: ${(err as Error)?.message}`);
      return 0;
    }
  }

  /** Entries older than anything they could still refuse are dropped. */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async prune(nowMs = Date.now()): Promise<number> {
    let after = 0;
    let dropped = 0;
    for (;;) {
      const rows = await this.redis.changesAfter(KEYS, { after, limit: PAGE });
      if (rows.length === 0) return dropped;
      after = rows[rows.length - 1]!.seq;
      const old = rows.filter((row) => isOld(row.value, nowMs)).map((row) => row.member);
      await this.redis.changeDrop(KEYS, old);
      dropped += old.length;
    }
  }
}

function isOld(raw: string | null, nowMs: number): boolean {
  try {
    const at = (JSON.parse(raw ?? '{}') as Partial<StoredMark>).at;
    return typeof at !== 'number' || at < nowMs - KEEP_SECONDS * 1000;
  } catch {
    return true;
  }
}
