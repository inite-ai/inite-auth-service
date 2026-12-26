import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { RedisService } from '../common/redis.service';
import { refusal } from '../common/problem/refusal';
import { promptAsksLogin } from './account-choice';

/** What an authorization request says about how recent the sign-in must be. */
export interface FreshnessRequest {
  clientId: string;
  /** The PKCE challenge: what ties a later code to the request that asked. */
  codeChallenge?: string;
  /** OIDC `prompt`, where the caller has it (GET /authorize). */
  prompt?: string;
  /** OIDC `max_age` in seconds, already validated (max-age.ts). */
  maxAge?: number;
}

interface StoredDemand {
  /** When a request for this challenge first asked for anything (epoch ms). */
  since?: number;
  /** `prompt=login` / `max_age=0`: the sign-in must be later than this (epoch ms). */
  loginAfter?: number;
  /** The smallest positive `max_age` asked for this challenge, in seconds. */
  maxAge?: number;
}

/**
 * Longer than a sign-in takes and than a relying party keeps a PKCE verifier
 * waiting. After it the demand is forgotten; the `auth_time` of the ID token
 * still states when the person signed in.
 */
export const FRESHNESS_DEMAND_TTL_SECONDS = 24 * 60 * 60;

const least = (a: number | undefined, b: number | undefined): number | undefined =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b);

/**
 * OIDC Core §3.1.2.1 `prompt=login` and `max_age`, held by the server.
 *
 * The request travels through the browser: /authorize redirects to the
 * sign-in pages, and they come back to the consent endpoints with the
 * parameters in hand. A rule the browser has to repeat is a rule it can leave
 * out, so what the request demanded is kept here, under the client and the
 * PKCE challenge. A code the relying party can redeem carries that challenge,
 * and every code passes OAuthService.createAuthorizationCode, which asks
 * here: a session that does not meet the demand gets no code for that
 * challenge, whichever endpoint it came through and whatever it sent.
 *
 * `prompt=login` (and `max_age=0`) records the moment the request arrived;
 * only a session authenticated after it is fresh. The first arrival wins, so
 * the same request resumed after the sign-in is not asked again. A positive
 * `max_age` is compared with the age of the session's authentication
 * (`session.authAt`, session-cutoff.ts), which every sign-in, passkey
 * confirmation and mailed-code confirmation stamps; a session authenticated
 * after the request first arrived has done what was asked, so a small
 * `max_age` cannot send the person round the sign-in screen again and again.
 */
@Injectable()
export class AuthFreshnessService {
  constructor(private readonly redis: RedisService) {}

  /**
   * GET /authorize and POST consent/request: keep what this request demands,
   * then say whether a session authenticated at `authAt` meets it.
   */
  async demand(request: FreshnessRequest, authAt: number | undefined): Promise<boolean> {
    const key = this.key(request);
    let stored = key ? await this.read(key) : {};
    const maxAge = request.maxAge ? request.maxAge : undefined;
    if (key && (asksLogin(request) || maxAge !== undefined)) {
      const next: StoredDemand = {
        since: stored.since ?? Date.now(),
        loginAfter: stored.loginAfter ?? (asksLogin(request) ? Date.now() : undefined),
        maxAge: least(stored.maxAge, maxAge),
      };
      if (next.loginAfter !== stored.loginAfter || next.maxAge !== stored.maxAge) {
        await this.redis.set(key, JSON.stringify(next), FRESHNESS_DEMAND_TTL_SECONDS);
      }
      stored = next;
    }
    return meets(stored, request, authAt);
  }

  /** The same answer without keeping anything: `prompt=none`, and the code valve. */
  async isFresh(request: FreshnessRequest, authAt: number | undefined): Promise<boolean> {
    const key = this.key(request);
    return meets(key ? await this.read(key) : {}, request, authAt);
  }

  /** RFC 9470 §3: 401 `insufficient_user_authentication` when the sign-in is not recent enough. */
  async assertFresh(request: FreshnessRequest, authAt: number | undefined): Promise<void> {
    if (await this.isFresh(request, authAt)) return;
    throw staleAuthentication();
  }

  private async read(key: string): Promise<StoredDemand> {
    const raw = await this.redis.get(key);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as StoredDemand;
      return {
        since: typeof parsed.since === 'number' ? parsed.since : undefined,
        loginAfter: typeof parsed.loginAfter === 'number' ? parsed.loginAfter : undefined,
        maxAge: typeof parsed.maxAge === 'number' ? parsed.maxAge : undefined,
      };
    } catch {
      // Unreadable: a sign-in from now on is the one demand that cannot be too weak.
      return { loginAfter: Date.now() };
    }
  }

  private key(request: FreshnessRequest): string | null {
    if (!request.clientId || !request.codeChallenge) return null;
    const digest = createHash('sha256')
      .update(`${request.clientId}\n${request.codeChallenge}`)
      .digest('hex');
    return `oauth:auth-freshness:${digest}`;
  }
}

export function staleAuthentication(): UnauthorizedException {
  const description = 'Sign in again to continue';
  const refused = new UnauthorizedException({
    error: 'insufficient_user_authentication',
    error_description: description,
  });
  refused.message = description;
  return refusal(refused, 'insufficient_user_authentication');
}

function asksLogin(request: FreshnessRequest): boolean {
  return promptAsksLogin(request.prompt) || request.maxAge === 0;
}

const later = (at: number, moment: number | undefined): boolean =>
  moment !== undefined && at > moment;

function meets(
  stored: StoredDemand,
  request: FreshnessRequest,
  authAt: number | undefined,
): boolean {
  // A session with no stamp was authenticated before anything asked here.
  const at = typeof authAt === 'number' && Number.isFinite(authAt) ? authAt : 0;
  // With no arrival on record, nothing can show the sign-in happened since.
  if ((asksLogin(request) || stored.loginAfter !== undefined) && !later(at, stored.loginAfter)) {
    return false;
  }
  const maxAge = least(stored.maxAge, request.maxAge || undefined);
  if (maxAge === undefined) return true;
  return Date.now() - at <= maxAge * 1000 || later(at, stored.since);
}
