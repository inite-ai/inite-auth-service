import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { configureIdentifierHashKey } from './identifier-hash';
import { MetricsService } from '../common/metrics.service';
import type { SecurityEvent, SecurityEventRecord } from './catalogue';
import { connectSecurityEventSinks, emitSecurityEvent, resetSecurityEventSinks } from './emit';
import { SecurityEventsStore } from './security-events.store';

/** A reason is a code. Anything else would be an unbounded metric label. */
const metricReason = (reason: string | null): string =>
  reason && /^[a-z0-9_.:-]{1,48}$/.test(reason) ? reason : reason ? 'other' : 'none';

/**
 * The emitter as the application runs it: events are counted on /metrics and
 * stored in `security_events`, beside the log line every event gets. The
 * table is what survives the container: a deploy recreates the container and
 * its log with it.
 *
 * Code that is built without dependency injection (a function called from
 * eight sign-up doors, the exception filter) calls `emitSecurityEvent`; it
 * reaches the same sinks once this service exists.
 */
@Injectable()
export class SecurityEventsService implements OnModuleDestroy {
  private readonly logger = new Logger(SecurityEventsService.name);

  constructor(
    private readonly store: SecurityEventsStore,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() config?: ConfigService,
  ) {
    // The key identifiers are hashed under is derived from a secret this
    // deployment already has (identifier-hash.ts): no new variable.
    const secret =
      config?.get<string>('REFRESH_TOKEN_HMAC_SECRET') ||
      config?.get<string>('SESSION_SECRET') ||
      config?.get<string>('JWT_SECRET');
    if (secret) configureIdentifierHashKey(secret);
    connectSecurityEventSinks({
      persist: (record) => this.store.insert(record),
      count: (record) => this.count(record),
      persistFailed: (record, error) => this.persistFailed(record, error),
    });
  }

  emit(event: SecurityEvent): void {
    emitSecurityEvent(event);
  }

  onModuleDestroy(): void {
    resetSecurityEventSinks();
  }

  private count(record: SecurityEventRecord): void {
    this.metrics?.securityEvents.inc({ event: record.event, outcome: record.outcome });
    // Every refusal by event, door and reason: three closed sets, and never
    // an identifier or a domain.
    if (record.outcome !== 'success' && record.reason) {
      this.metrics?.securityRefusals.inc({
        event: record.event,
        door: record.door ?? 'none',
        reason: metricReason(record.reason),
      });
    }
    if (record.event === 'signin.succeeded' || record.event === 'signin.refused') {
      this.metrics?.signIns.inc({
        method: record.door ?? 'unknown',
        outcome: record.outcome,
        reason: metricReason(record.reason),
      });
    }
  }

  /** The line is already on stdout; the row is not. Counted, so the gap can alert. */
  private persistFailed(record: SecurityEventRecord, error: unknown): void {
    this.metrics?.securityEventWriteFailures.inc();
    const message = error instanceof Error ? error.message.split('\n')[0] : 'unknown';
    this.logger.warn(`security event not stored [${record.event}]: ${message}`);
  }
}
