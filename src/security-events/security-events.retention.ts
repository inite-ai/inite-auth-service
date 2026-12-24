import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SettingsService } from '../common/settings/settings.service';
import { durationSeconds } from '../oauth/token-expiry';
import { SecurityEventsStore } from './security-events.store';

export const SECURITY_EVENTS_RETENTION = 'SECURITY_EVENTS_RETENTION';
export const SECURITY_EVENTS_VOLUME_RETENTION = 'SECURITY_EVENTS_VOLUME_RETENTION';
export const DEFAULT_RETENTION = '400d';
export const DEFAULT_VOLUME_RETENTION = '90d';

const DAY_SECONDS = 86_400;
const HOUR_MS = 3_600_000;
const FIRST_RUN_MS = 60_000;

/**
 * How long security events are kept. Two runtime settings (Admin → Settings):
 * one for changes (accounts, clients, consents, operator actions), one for
 * the high-volume events (sign-ins, tokens, refusals). A value that is not a
 * duration, or shorter than a day, is not obeyed: the default applies, so a
 * typo cannot empty the table.
 */
@Injectable()
export class SecurityEventsRetention implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SecurityEventsRetention.name);
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly store: SecurityEventsStore,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    // unref: the job never keeps the process alive on its own.
    this.timers = [
      setTimeout(() => void this.run(), FIRST_RUN_MS).unref(),
      setInterval(() => void this.run(), HOUR_MS).unref(),
    ];
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }

  /** The effective retention of each class, in seconds. */
  periods(): { change: number; volume: number } {
    return {
      change: this.seconds(SECURITY_EVENTS_RETENTION, DEFAULT_RETENTION),
      volume: this.seconds(SECURITY_EVENTS_VOLUME_RETENTION, DEFAULT_VOLUME_RETENTION),
    };
  }

  /** One pass. Several replicas may run it at once: removing the same old rows twice is harmless. */
  async run(now: Date = new Date()): Promise<{ change: number; volume: number } | null> {
    const periods = this.periods();
    try {
      const removed = await this.store.prune({
        change: new Date(now.getTime() - periods.change * 1000),
        volume: new Date(now.getTime() - periods.volume * 1000),
      });
      if (removed.change + removed.volume > 0) {
        this.logger.log(`security events past retention removed: ${JSON.stringify(removed)}`);
      }
      return removed;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message.split('\n')[0] : 'unknown';
      this.logger.warn(`security event retention pass failed: ${message}`);
      return null;
    }
  }

  private seconds(key: string, fallback: string): number {
    const set = durationSeconds(this.settings.value(key, fallback));
    if (set !== null && set >= DAY_SECONDS) return set;
    return durationSeconds(fallback) ?? DAY_SECONDS;
  }
}
