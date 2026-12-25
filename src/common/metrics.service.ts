import { Injectable, OnModuleInit } from '@nestjs/common';
import {
  Counter,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from 'prom-client';

/**
 * Application metrics registry. Exposes /metrics scrape data for
 * Prometheus / Grafana.
 *
 * Goals for the metric set:
 *   - alert on auth failures (credential stuffing, broken client)
 *   - SLO histograms by grant type (auth_code vs refresh vs M2M
 *     have different latency budgets — M2M is the only one we
 *     care about as hot path)
 *   - operational health (audit-log write failure rate)
 *
 * Add new metrics here, not as one-offs scattered across services —
 * a single registry keeps /metrics output clean and prevents the
 * `register Metric already registered` foot-gun.
 */
@Injectable()
export class MetricsService implements OnModuleInit {
  readonly registry = new Registry();

  readonly tokensIssued: Counter<string>;
  readonly tokenFailures: Counter<string>;
  readonly tokenLatency: Histogram<string>;
  readonly authAttempts: Counter<string>;
  readonly accountLockouts: Counter<string>;
  readonly auditWriteFailures: Counter<string>;
  readonly securityEvents: Counter<string>;
  readonly securityEventWriteFailures: Counter<string>;
  readonly signIns: Counter<string>;
  readonly challengeVerifications: Counter<string>;
  readonly accessPolicyWouldDeny: Counter<string>;
  readonly securityRefusals: Counter<string>;
  readonly securityAlerts: Counter<string>;
  readonly tokenIntrospections: Counter<string>;

  constructor() {
    this.accessPolicyWouldDeny = new Counter({
      name: 'auth_access_policy_would_deny_total',
      help: 'Requests their guards admitted that the route\'s @Access declaration would refuse',
      labelNames: ['mode', 'policy', 'principal', 'reason'] as const,
      registers: [this.registry],
    });

    this.tokensIssued = new Counter({
      name: 'oauth_tokens_issued_total',
      help: 'Successful token issuances by grant type',
      labelNames: ['grant_type'] as const,
      registers: [this.registry],
    });

    this.tokenFailures = new Counter({
      name: 'oauth_token_failures_total',
      help: 'Failed token requests by grant type and reason',
      labelNames: ['grant_type', 'reason'] as const,
      registers: [this.registry],
    });

    this.tokenLatency = new Histogram({
      name: 'oauth_token_request_duration_seconds',
      help: 'Latency of /oauth/token by grant type',
      labelNames: ['grant_type', 'status'] as const,
      // Match expected ranges: M2M is fastest (~5ms ideal),
      // authorization_code touches PKCE + JWT sign (~30-100ms).
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [this.registry],
    });

    this.authAttempts = new Counter({
      name: 'auth_password_attempts_total',
      help: 'Password login attempts',
      labelNames: ['result'] as const, // 'success' | 'invalid' | 'locked'
      registers: [this.registry],
    });

    this.accountLockouts = new Counter({
      name: 'auth_account_lockouts_total',
      help: 'Times an account crossed the lockout threshold',
      registers: [this.registry],
    });

    this.auditWriteFailures = new Counter({
      name: 'audit_log_write_failures_total',
      help: 'DB write failures on the OAuth audit log',
      registers: [this.registry],
    });

    // Labels are catalogue names and reason codes only: never a client id, a
    // user id or an address. Those questions are answered from the events.
    this.securityEvents = new Counter({
      name: 'security_events_total',
      help: 'Security events emitted, by catalogue name and outcome',
      labelNames: ['event', 'outcome'] as const,
      registers: [this.registry],
    });

    this.securityEventWriteFailures = new Counter({
      name: 'security_event_write_failures_total',
      help:
        'Security events not stored in the security_events table, by class (change, volume) and effect (lost: only the log line exists; change_rolled_back: the change it belonged to was not made)',
      labelNames: ['class', 'effect'] as const,
      registers: [this.registry],
    });

    this.challengeVerifications = new Counter({
      name: 'auth_challenge_verifications_total',
      help: 'Challenge tokens (Turnstile) verified, by door action and result',
      labelNames: ['action', 'result'] as const,
      registers: [this.registry],
    });

    this.signIns = new Counter({
      name: 'auth_signin_total',
      help: 'Sign-ins by method (door), outcome and reason code',
      labelNames: ['method', 'outcome', 'reason'] as const,
      registers: [this.registry],
    });

    this.securityRefusals = new Counter({
      name: 'security_event_refusals_total',
      help: 'Refused or failed security events by catalogue name, door and reason code',
      labelNames: ['event', 'door', 'reason'] as const,
      registers: [this.registry],
    });

    this.tokenIntrospections = new Counter({
      name: 'oauth_token_introspections_total',
      help: 'RFC 7662 answers by result, verdict, kind of token, how the token names the caller, and the caller rule mode',
      labelNames: ['result', 'verdict', 'kind', 'caller', 'mode'] as const,
      registers: [this.registry],
    });

    this.securityAlerts = new Counter({
      name: 'security_alerts_total',
      help: 'Security alerts raised by the evaluator, by rule',
      labelNames: ['rule'] as const,
      registers: [this.registry],
    });
  }

  onModuleInit(): void {
    // Standard process/runtime metrics (event loop lag, GC,
    // resident memory, FD count). Cheap to collect, invaluable
    // when something starts leaking.
    collectDefaultMetrics({ register: this.registry });
  }

  async expose(): Promise<{ contentType: string; body: string }> {
    return {
      contentType: this.registry.contentType,
      body: await this.registry.metrics(),
    };
  }
}
