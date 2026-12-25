import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DbHealthService } from './db-health.service';
import { JwksService } from './jwks.service';
import { RedisService } from './redis.service';
import { AppSettingsStore } from './settings/app-settings.store';

/** One dependency probe may take this long before it counts as failed. */
export const READINESS_CHECK_TIMEOUT_MS = 2000;
/** An answer is reused for this long, so a burst of probes costs one round of checks. */
export const READINESS_CACHE_MS = 1000;

export type ReadinessStatus = 'ok' | 'degraded' | 'shutting_down';

/**
 * The public answer of `GET /ready`: a status and, per dependency, whether it
 * passed. No error text and no timings: the caller is anonymous.
 */
export interface ReadinessReport {
  status: ReadinessStatus;
  checks: Record<string, { ok: boolean }>;
  timestamp: string;
}

const SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/**
 * Readiness: can this process serve a request right now.
 *
 * Liveness (`GET /health`) only says the process answers; a restart does not
 * repair a database outage, so it does not look at dependencies. Readiness
 * does, and it turns false the moment the process is told to stop, so a proxy
 * that asks stops sending new requests while Nest's shutdown hooks
 * (`app.enableShutdownHooks()` in main.ts) let the ones in flight finish.
 */
@Injectable()
export class ReadinessService implements OnModuleInit, OnModuleDestroy {
  private shuttingDown = false;
  private cached: { at: number; report: ReadinessReport } | null = null;
  private running: Promise<ReadinessReport> | null = null;
  private readonly onSignal = (): void => {
    this.shuttingDown = true;
  };

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly dbHealth: DbHealthService,
    private readonly redis: RedisService,
    private readonly settingsStore: AppSettingsStore,
    private readonly jwks: JwksService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    // `once`: Nest re-raises the signal when its hooks are done, and a
    // listener still attached then would keep the process from exiting.
    for (const signal of SIGNALS) process.once(signal, this.onSignal);
  }

  /** First of Nest's shutdown hooks: also covers `app.close()` without a signal. */
  onModuleDestroy(): void {
    this.shuttingDown = true;
    for (const signal of SIGNALS) process.removeListener(signal, this.onSignal);
  }

  isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  async report(): Promise<ReadinessReport> {
    if (this.shuttingDown) {
      return { status: 'shutting_down', checks: {}, timestamp: new Date().toISOString() };
    }
    if (this.cached && Date.now() - this.cached.at < READINESS_CACHE_MS) return this.cached.report;
    // Callers that arrive while a round is running wait for it instead of starting another.
    this.running ??= this.runChecks().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runChecks(): Promise<ReadinessReport> {
    const [db, redis] = await Promise.all([
      passes(async () => {
        await this.dbHealth.ping();
        return true;
      }),
      passes(async () => (await this.redis.ping()) === 'PONG'),
    ]);
    const checks = {
      db: { ok: db },
      redis: { ok: redis },
      settings: { ok: this.settingsStore.hasLoaded() },
      signing_key: { ok: this.hasSigningKey() },
    };
    const report: ReadinessReport = {
      status: Object.values(checks).every((c) => c.ok) ? 'ok' : 'degraded',
      checks,
      timestamp: new Date().toISOString(),
    };
    this.cached = { at: Date.now(), report };
    return report;
  }

  /** RS256: the active key is in the published set. HS256 (outside production): the secret is set. */
  private hasSigningKey(): boolean {
    if (!this.jwks.isRs256Enabled()) return !!this.config.get<string>('JWT_SECRET');
    const activeKid = this.jwks.getActiveKid();
    return this.jwks.getJwks().keys.some((key) => key.kid === activeKid);
  }
}

/** A probe passes when it resolves true in time; a rejection or a timeout is a failure. */
async function passes(probe: () => Promise<boolean>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), READINESS_CHECK_TIMEOUT_MS);
    timer.unref();
  });
  try {
    return await Promise.race([probe().catch(() => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
