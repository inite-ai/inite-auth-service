import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../redis.service';
import { MetricsService } from '../metrics.service';
import { SettingsService } from '../settings/settings.service';
import { TURNSTILE_VERIFY_URL_DEFAULT } from '../settings/turnstile-settings';

/** Which doors a route belongs to: one that starts an account or mails an unproven address, or a sign-in. */
export type ChallengeScope = 'signup' | 'signin';

export type ChallengeOutcome =
  | { result: 'passed' }
  /** The token is missing, used, or the verifier said no. `codes` are stable codes, never free text. */
  | { result: 'failed'; codes: string[] }
  /** The verifier did not answer. */
  | { result: 'unavailable'; reason: string };

/** What the sign-in pages need to show the challenge. Nothing here is secret. */
export interface ChallengeBrowserConfig {
  enabled: boolean;
  provider?: 'turnstile';
  siteKey?: string;
  /** The scopes whose forms show the widget. */
  protects?: ChallengeScope[];
}

const VERIFY_TIMEOUT_MS = 4000;
/** A Turnstile token is valid for 300 s; a used one is remembered a little longer. */
const USED_TTL_SECONDS = 600;
const MAX_TOKEN_LENGTH = 2048;
/** Verifier answers that are its failure or this server's misconfiguration, not the visitor's. */
const VERIFIER_FAULT = new Set(['internal-error', 'missing-input-secret', 'invalid-input-secret']);

interface SiteverifyAnswer {
  success?: boolean;
  hostname?: string;
  action?: string;
  'error-codes'?: string[];
  metadata?: { result_with_testing_key?: boolean };
}

/**
 * Cloudflare Turnstile, verified on the server.
 *
 * Off until an operator sets the two keys and turns it on (Admin →
 * Settings), all at runtime. A token is checked with Cloudflare's
 * siteverify under a timeout; its hostname must be the one the sign-in
 * pages are served on and its action the door's; and it is used once: a
 * token seen before is refused here without asking Cloudflare again.
 */
@Injectable()
export class ChallengeService {
  private readonly logger = new Logger(ChallengeService.name);
  /** Replaced in tests. */
  fetchImpl: typeof fetch = (...args) => fetch(...args);

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
    private readonly redis: RedisService,
    private readonly metrics: MetricsService,
  ) {}

  /** On, and both keys set: a flag alone, without keys, changes nothing. */
  active(): boolean {
    return this.settings.flag('TURNSTILE_ENABLED') && !!this.siteKey() && !!this.secretKey();
  }

  /** Whether a door of this scope asks for a token now (TURNSTILE_MODE). */
  applies(scope: ChallengeScope): boolean {
    return this.active() && this.scopes().includes(scope);
  }

  failOpen(): boolean {
    return this.settings.flag('TURNSTILE_FAIL_OPEN');
  }

  browserConfig(): ChallengeBrowserConfig {
    if (!this.active()) return { enabled: false };
    return {
      enabled: true,
      provider: 'turnstile',
      siteKey: this.siteKey(),
      protects: this.scopes(),
    };
  }

  /** Verify one token for one door. Counted by action and result. */
  async verify(input: {
    token: string | undefined;
    action: string;
    ip?: string | null;
  }): Promise<ChallengeOutcome> {
    const outcome = await this.check(input);
    this.metrics.challengeVerifications.inc({ action: input.action, result: outcome.result });
    return outcome;
  }

  private async check(input: {
    token: string | undefined;
    action: string;
    ip?: string | null;
  }): Promise<ChallengeOutcome> {
    const token = input.token?.trim();
    if (!token) return { result: 'failed', codes: ['missing-input-response'] };
    if (token.length > MAX_TOKEN_LENGTH)
      return { result: 'failed', codes: ['invalid-input-response'] };

    const usedKey = `challenge:used:${createHash('sha256').update(token).digest('hex')}`;
    let fresh: boolean;
    try {
      fresh = await this.redis.setIfAbsent(usedKey, '1', USED_TTL_SECONDS);
    } catch {
      return { result: 'unavailable', reason: 'store_unavailable' };
    }
    if (!fresh) return { result: 'failed', codes: ['timeout-or-duplicate'] };

    const answer = await this.siteverify(token, input.ip);
    if ('reason' in answer) {
      // Nothing was learned about the token: the person may send it again.
      await this.redis.del(usedKey).catch(() => undefined);
      return { result: 'unavailable', reason: answer.reason };
    }
    if (answer.metadata?.result_with_testing_key === true) {
      // Cloudflare's testing keys hand every visitor the same placeholder
      // token and accept it any number of times: it cannot be single-use.
      await this.redis.del(usedKey).catch(() => undefined);
    }
    return this.judge(answer, input.action);
  }

  private judge(answer: SiteverifyAnswer, action: string): ChallengeOutcome {
    const codes = (answer['error-codes'] ?? []).filter((c) => typeof c === 'string').slice(0, 5);
    if (answer.success !== true) {
      if (codes.some((c) => VERIFIER_FAULT.has(c)))
        return { result: 'unavailable', reason: codes[0] ?? 'verifier_error' };
      return { result: 'failed', codes: codes.length > 0 ? codes : ['not-successful'] };
    }
    // Cloudflare's documented testing keys answer with a placeholder
    // hostname and no action; whoever configured them chose that.
    if (answer.metadata?.result_with_testing_key === true) return { result: 'passed' };
    if (!this.hostnames().includes((answer.hostname ?? '').toLowerCase())) {
      return { result: 'failed', codes: ['hostname-mismatch'] };
    }
    if (answer.action !== action) return { result: 'failed', codes: ['action-mismatch'] };
    return { result: 'passed' };
  }

  private async siteverify(
    token: string,
    ip?: string | null,
  ): Promise<SiteverifyAnswer | { reason: string }> {
    const body = new URLSearchParams({ secret: this.secretKey(), response: token });
    if (ip) body.set('remoteip', ip);
    try {
      const response = await this.fetchImpl(
        this.settings.value('TURNSTILE_VERIFY_URL', TURNSTILE_VERIFY_URL_DEFAULT),
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body,
          signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
          redirect: 'error',
        },
      );
      if (!response.ok) return { reason: `http_${response.status}` };
      const answer = (await response.json()) as SiteverifyAnswer;
      return answer && typeof answer === 'object' ? answer : { reason: 'bad_answer' };
    } catch (error: unknown) {
      const name = error instanceof Error ? error.name : 'Error';
      this.logger.warn(`challenge verification did not answer: ${name}`);
      return { reason: name === 'TimeoutError' ? 'timeout' : 'unreachable' };
    }
  }

  private scopes(): ChallengeScope[] {
    return this.settings.value('TURNSTILE_MODE', 'signup').trim() === 'all'
      ? ['signup', 'signin']
      : ['signup'];
  }

  /** The hostname the sign-in pages are served on: the one a widget for them is created for. */
  private hostnames(): string[] {
    try {
      return [
        new URL(
          this.config.get<string>('FRONTEND_URL', 'http://localhost:3000'),
        ).hostname.toLowerCase(),
      ];
    } catch {
      return [];
    }
  }

  private siteKey(): string {
    return this.settings.value('TURNSTILE_SITE_KEY').trim();
  }

  private secretKey(): string {
    return this.settings.value('TURNSTILE_SECRET_KEY').trim();
  }
}
