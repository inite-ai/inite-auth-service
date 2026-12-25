import { createHash } from 'node:crypto';
import { Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis.service';
import { SettingsService } from '../settings/settings.service';
import { settingDef } from '../settings/settings.registry';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { fetchedDisposableDomainCount, setFetchedDisposableDomains } from './disposable-email';
import { safeFetch } from '../safe-fetch';
import { fetchDomainList, parseSources, type SourceFetch } from './disposable-list-source';

export const DISPOSABLE_LIST_REFRESHED_EVENT = 'signup.disposable_list.refreshed';
export const DISPOSABLE_LIST_REFRESH_FAILED_EVENT = 'signup.disposable_list.refresh_failed';

const HOUR_MS = 60 * 60 * 1000;
/** A source that failed is not asked again sooner than this. */
const RETRY_MS = HOUR_MS;
/** A refresh that would drop more than this share of a source's list is refused. */
const MAX_SHRINK = 0.2;
const LOCK_KEY = 'signup:disposable-list:refresh';
const LOCK_SECONDS = 300;
const SYNC_AFTER_PEER_MS = 30_000;

const STATUS_SELECT = {
  sourceUrl: true,
  domainCount: true,
  hash: true,
  etag: true,
  fetchedAt: true,
  checkedAt: true,
  attemptedAt: true,
  lastError: true,
  lastErrorAt: true,
} as const;

interface SourceRow {
  sourceUrl: string;
  domainCount: number;
  hash: string;
  etag: string | null;
  fetchedAt: Date | null;
  checkedAt: Date | null;
  attemptedAt: Date | null;
  lastError: string | null;
  lastErrorAt: Date | null;
}

export interface DisposableListStatus {
  /** SIGNUP_DISPOSABLE_LIST_ENABLED. */
  enabled: boolean;
  /** Fetched domains in this instance's memory now. */
  domainsInMemory: number;
  /** True while no source has ever delivered a list: only the operator's own blocked domains and the short list in the code apply. */
  waitingForFirstList: boolean;
  refreshHours: number;
  /** Entries of the setting that are not https URLs and are not fetched. */
  refusedSources: string[];
  sources: Array<{
    source: string;
    domainCount: number;
    /** When the list of this source last changed. */
    fetchedAt: string | null;
    /** When the source last answered with a usable list or "not modified". */
    checkedAt: string | null;
    lastError: string | null;
    lastErrorAt: string | null;
  }>;
}

/**
 * The list of disposable e-mail domains as data this service owns.
 *
 * It is not in the repository and needs no release to change: the service
 * fetches it from the sources an operator configures
 * (SIGNUP_DISPOSABLE_LIST_SOURCES), keeps it in Postgres (one row per
 * source) and holds it in memory as a Set, which is what a sign-up asks. One
 * instance refreshes at a time (a Redis lock); the others see the new hash
 * and reload. A fetch that fails, or brings something that is not a list or
 * is much shorter than the one held, changes nothing: the list held stays,
 * and the failure is recorded.
 *
 * With an empty table (a first start) the sources are fetched at once in
 * the background. Until a list has arrived only the operator's own blocked
 * domains and the short list in the code refuse an address.
 */
@Injectable()
export class DisposableListService implements OnApplicationBootstrap {
  private readonly logger = new Logger(DisposableListService.name);
  /** Replaced in tests. */
  fetchImpl: SourceFetch = safeFetch;
  /** What is in memory: the hashes of the rows it was built from. */
  private loaded = '';

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly settings: SettingsService,
    @Optional() private readonly audit?: OAuthAuditService,
  ) {}

  /** Never waited for: the service starts whether or not a source answers. */
  onApplicationBootstrap(): void {
    void this.tick().catch((error: unknown) =>
      this.logger.error(`first load failed: ${messageOf(error)}`),
    );
  }

  /**
   * Every ten minutes, and once at start: take over a list another instance
   * stored, then ask the sources that are due.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async tick(now: Date = new Date()): Promise<void> {
    await this.sync();
    if (!this.settings.flag('SIGNUP_DISPOSABLE_LIST_ENABLED')) return;
    if (await this.refresh({ now })) return;
    // Another instance is asking the sources: take over what it stores.
    setTimeout(() => void this.sync().catch(() => undefined), SYNC_AFTER_PEER_MS).unref();
  }

  /** Reload the Set when the stored lists are not the ones in memory. */
  async sync(): Promise<void> {
    const { urls } = this.sources();
    const rows = (await this.rows()).filter((row) => urls.includes(row.sourceUrl));
    if (signature(rows) !== this.loaded) await this.load();
  }

  /** Read the stored lists of the configured sources into memory. */
  async load(): Promise<number> {
    const { urls } = this.sources();
    const rows = urls.length
      ? await this.prisma.signupDomainList.findMany({
          where: { sourceUrl: { in: urls } },
          select: { sourceUrl: true, hash: true, domains: true },
        })
      : [];
    const domains = new Set<string>();
    for (const row of rows) for (const d of row.domains.split('\n')) if (d) domains.add(d);
    setFetchedDisposableDomains(domains);
    this.loaded = signature(rows);
    return domains.size;
  }

  /**
   * Ask the sources: those that are due, or all of them with `force` (the
   * admin's "Refresh now"). Returns false when another instance is doing it.
   */
  async refresh(opts: { force?: boolean; now?: Date } = {}): Promise<boolean> {
    const now = opts.now ?? new Date();
    const { urls } = this.sources();
    const rows = new Map((await this.rows()).map((row) => [row.sourceUrl, row]));
    const due = urls.filter((url) => opts.force || this.isDue(rows.get(url), now));
    if (due.length === 0) return true;
    if (!(await this.lock())) return false;
    try {
      for (const url of due) await this.refreshOne(url, rows.get(url), now);
      // A source taken out of the setting is forgotten with its list.
      await this.prisma.signupDomainList.deleteMany({ where: { sourceUrl: { notIn: urls } } });
      await this.load();
    } finally {
      await this.redis.del(LOCK_KEY).catch(() => undefined);
    }
    return true;
  }

  async status(): Promise<DisposableListStatus> {
    const { urls, refused } = this.sources();
    const rows = new Map((await this.rows()).map((row) => [row.sourceUrl, row]));
    const iso = (at: Date | null | undefined): string | null => at?.toISOString() ?? null;
    const sources = urls.map((source) => {
      const row = rows.get(source);
      return {
        source,
        domainCount: row?.domainCount ?? 0,
        fetchedAt: iso(row?.fetchedAt),
        checkedAt: iso(row?.checkedAt),
        lastError: row?.lastError ?? null,
        lastErrorAt: iso(row?.lastErrorAt),
      };
    });
    return {
      enabled: this.settings.flag('SIGNUP_DISPOSABLE_LIST_ENABLED'),
      domainsInMemory: fetchedDisposableDomainCount(),
      waitingForFirstList: sources.every((s) => s.domainCount === 0),
      refreshHours: this.refreshHours(),
      refusedSources: refused,
      sources,
    };
  }

  private async refreshOne(url: string, held: SourceRow | undefined, now: Date): Promise<void> {
    const answer = await fetchDomainList(url, {
      etag: held?.domainCount ? held.etag : null,
      fetchImpl: this.fetchImpl,
    });
    if (answer.kind === 'not-modified') {
      await this.store(url, {
        checkedAt: now,
        attemptedAt: now,
        lastError: null,
        lastErrorAt: null,
      });
      return;
    }
    if (answer.kind === 'error') return this.failed(url, answer.code, now);
    const before = held?.domainCount ?? 0;
    if (answer.domains.length < before * (1 - MAX_SHRINK)) return this.failed(url, 'shrunk', now);

    const domains = answer.domains.join('\n');
    const hash = createHash('sha256').update(domains).digest('hex');
    const changed = hash !== held?.hash;
    await this.store(url, {
      checkedAt: now,
      attemptedAt: now,
      lastError: null,
      lastErrorAt: null,
      etag: answer.etag,
      ...(changed ? { domains, hash, domainCount: answer.domains.length, fetchedAt: now } : {}),
    });
    if (!changed) return;
    this.logger.log(
      `${DISPOSABLE_LIST_REFRESHED_EVENT} ${JSON.stringify({ source: nameOf(url), domains: answer.domains.length, before })}`,
    );
    await this.audit?.record({
      event: DISPOSABLE_LIST_REFRESHED_EVENT,
      success: true,
      metadata: { source: nameOf(url), domains: answer.domains.length, before },
    });
  }

  /** The list held is kept as it is; only the failure is written down. */
  private async failed(url: string, code: string, now: Date): Promise<void> {
    await this.store(url, { attemptedAt: now, lastError: code, lastErrorAt: now });
    this.logger.warn(
      `${DISPOSABLE_LIST_REFRESH_FAILED_EVENT} ${JSON.stringify({ source: nameOf(url), error: code })}`,
    );
    await this.audit?.record({
      event: DISPOSABLE_LIST_REFRESH_FAILED_EVENT,
      success: false,
      metadata: { source: nameOf(url), error: code },
    });
  }

  private async store(sourceUrl: string, data: Record<string, unknown>): Promise<void> {
    await this.prisma.signupDomainList.upsert({
      where: { sourceUrl },
      create: { sourceUrl, ...data },
      update: data,
    });
  }

  /** Due: never asked, or the last good answer is older than the setting and the last try older than an hour. */
  private isDue(row: SourceRow | undefined, now: Date): boolean {
    if (!row?.attemptedAt) return true;
    if (now.getTime() - row.attemptedAt.getTime() < RETRY_MS && (row.lastError || !row.checkedAt))
      return false;
    if (!row.checkedAt || row.lastError) return true;
    return now.getTime() - row.checkedAt.getTime() >= this.refreshHours() * HOUR_MS;
  }

  /** One instance asks the sources at a time. Without Redis nobody does: the list held stays. */
  private async lock(): Promise<boolean> {
    try {
      return await this.redis.setIfAbsent(LOCK_KEY, '1', LOCK_SECONDS);
    } catch (error: unknown) {
      this.logger.warn(`disposable list not refreshed, no lock: ${messageOf(error)}`);
      return false;
    }
  }

  private rows(): Promise<SourceRow[]> {
    return this.prisma.signupDomainList.findMany({ select: STATUS_SELECT });
  }

  private sources(): { urls: string[]; refused: string[] } {
    const key = 'SIGNUP_DISPOSABLE_LIST_SOURCES';
    return parseSources(this.settings.value(key, settingDef(key)?.default));
  }

  private refreshHours(): number {
    const key = 'SIGNUP_DISPOSABLE_LIST_REFRESH_HOURS';
    const raw = this.settings.value(key).trim();
    const hours = /^\d+$/.test(raw) ? Number(raw) : 0;
    return hours >= 1 ? hours : Number(settingDef(key)?.default ?? 24);
  }
}

/** What identifies the stored lists: every source with the hash of its list. */
function signature(rows: Array<{ sourceUrl: string; hash: string }>): string {
  return rows
    .map((row) => `${row.sourceUrl}=${row.hash}`)
    .sort()
    .join('|');
}

/** A source as it is logged: where it is, without any query string. */
function nameOf(url: string): string {
  try {
    const { host, pathname } = new URL(url);
    return `${host}${pathname}`;
  } catch {
    return 'invalid';
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'unknown error';
