import { Injectable, Optional } from '@nestjs/common';
import type { OAuthClient } from '@prisma/client';
import { ACCOUNT_STATE_SELECT, isAccountDisabled } from '../account/account-state';
import { AuthService } from '../auth/auth.service';
import { carriesDemoClaim, isDemoPersonaUser } from '../auth/demo-boundary';
import { MetricsService } from '../common/metrics.service';
import {
  INTROSPECTION_CALLER_RULE_MODE,
  introspectionCallerRuleMode,
  type IntrospectionCallerRuleMode,
} from '../common/settings/introspection-settings';
import { SettingsService } from '../common/settings/settings.service';
import { PrismaService } from '../prisma/prisma.service';
import { emitSecurityEvent } from '../security-events/emit';
import { ApiKeysService } from './api-keys.service';
import {
  callerAllowed,
  callerLabel,
  callerMatch,
  introspectedKind,
  isIntrospectableKind,
  type CallerMatch,
  type IntrospectedKind,
  type IntrospectionVerdict,
} from './introspection-decision';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { introspectedRoleClaims } from './org-claims';

type Claims = Record<string, unknown>;

const INACTIVE = { active: false } as const;
const ACCOUNT_SELECT = { email: true, metadata: true, ...ACCOUNT_STATE_SELECT } as const;

/** What was asked about, once it is known what it is. */
interface Subject {
  kind: IntrospectedKind;
  claims: Claims;
  /** The response when the answer is `active`. */
  answer: () => Record<string, unknown>;
}

/**
 * The RFC 7662 decision: what a token is, whether it is still good, and
 * whether this caller is the one to be told.
 *
 *  1. What it is. Only a person's access token, a client's own token, an
 *     exchanged token and an API key are ever active
 *     (introspection-decision.ts). Everything else this server signs answers
 *     `{active: false}`, as a token it never made does.
 *  2. Whether it is still good: the client it was issued to is not suspended,
 *     and the account it names exists and is not disabled.
 *  3. The caller rule: the token names the caller, in `aud` or as its client.
 *     INTROSPECTION_CALLER_RULE_MODE: `observe` answers as before and records
 *     the mismatch; `enforce` answers `{active: false}`.
 *
 * Every answer is counted and written as `token.introspected`. The response
 * never says why a token is inactive (RFC 7662 §2.2).
 */
@Injectable()
export class TokenIntrospectionService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly authService: AuthService,
    private readonly clientRegistry: OAuthClientRegistryService,
    private readonly apiKeys: ApiKeysService,
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  /** `caller` is the client that authenticated the request. */
  async introspect(token: string, caller: OAuthClient): Promise<Record<string, unknown>> {
    const mode = introspectionCallerRuleMode(this.settings.raw(INTROSPECTION_CALLER_RULE_MODE));
    const subject = await this.subjectOf(token);
    if (!subject) {
      return this.answered(INACTIVE, { verdict: 'not_recognised', kind: 'unknown', caller, mode });
    }
    const { kind, claims } = subject;
    const match = callerMatch(caller, claims);
    const state = isIntrospectableKind(kind)
      ? await this.stateOf(kind, claims)
      : 'kind_not_introspectable';
    if (state !== 'active') {
      return this.answered(INACTIVE, { verdict: state, kind, claims, caller, match, mode });
    }
    if (callerAllowed(match)) {
      return this.answered(subject.answer(), { verdict: 'active', kind, claims, caller, match, mode });
    }
    if (mode === 'enforce') {
      return this.answered(INACTIVE, { verdict: 'caller_mismatch', kind, claims, caller, match, mode });
    }
    return this.answered(subject.answer(), {
      verdict: 'active_caller_mismatch',
      kind,
      claims,
      caller,
      match,
      mode,
    });
  }

  /** A JWT this server signed, or an opaque API key; null for anything else. */
  private async subjectOf(token: string): Promise<Subject | null> {
    let claims: Claims;
    try {
      claims = await this.authService.verifyToken(token);
    } catch {
      // Not one of our JWTs — maybe a long-lived opaque API key.
      const key = await this.apiKeys.introspectionClaims(token);
      return key ? { kind: 'api_key', claims: key, answer: () => ({ active: true, ...key }) } : null;
    }
    return { kind: introspectedKind(claims), claims, answer: () => activeAnswer(claims) };
  }

  /** Whether a token of an introspectable kind is still good. */
  private async stateOf(kind: IntrospectedKind, claims: Claims): Promise<IntrospectionVerdict> {
    // An API key's row was read, with its account, when its claims were built.
    if (kind === 'api_key') return 'active';
    if (await this.clientRegistry.isClientSuspended(claims.client_id)) return 'client_suspended';
    if (kind === 'access') return this.personState({ id: claims.userId as string }, true);
    // An exchanged token names its subject by DID and has dropped `userId`;
    // a client's own token exchanged for itself names no account at all.
    if (kind === 'delegated' && typeof claims.sub === 'string') {
      return this.personState({ did: claims.sub }, false);
    }
    return 'active';
  }

  /**
   * The account a token names: it exists (when the token says it must), is
   * not disabled, and is not a demo persona holding what reads as an ordinary
   * access token (auth/demo-boundary.ts).
   */
  private async personState(
    where: { id: string } | { did: string },
    required: boolean,
  ): Promise<IntrospectionVerdict> {
    const user = await this.prisma.user.findUnique({ where, select: ACCOUNT_SELECT });
    if (!user) return required ? 'account_missing' : 'active';
    if (isAccountDisabled(user)) return 'account_disabled';
    if (required && isDemoPersonaUser(user)) return 'kind_not_introspectable';
    return 'active';
  }

  private answered<T extends Record<string, unknown>>(
    response: T,
    seen: {
      verdict: IntrospectionVerdict;
      kind: IntrospectedKind;
      claims?: Claims;
      caller: OAuthClient;
      match?: CallerMatch;
      mode: IntrospectionCallerRuleMode;
    },
  ): T {
    const { verdict, kind, caller, match, mode } = seen;
    const result = response.active === true ? 'active' : 'inactive';
    this.metrics?.tokenIntrospections.inc({
      result,
      verdict,
      kind,
      caller: match ? callerLabel(match) : 'none',
      mode,
    });
    const named = namedBy(kind, seen.claims);
    emitSecurityEvent({
      event: 'token.introspected',
      actor: { kind: 'machine', clientId: caller.clientId },
      clientId: named.issuedTo,
      audience: named.audience,
      subjectUserId: named.userId,
      details: {
        result,
        verdict,
        issuedKind: kind,
        issuedTo: named.issuedTo,
        callerClientId: caller.clientId,
        audienceMatch: match?.audience ?? false,
        clientMatch: match?.client ?? false,
        mode,
      },
    });
    return response;
  }
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** Whom a token names, for the record: its client, its audience and its account. */
function namedBy(
  kind: IntrospectedKind,
  claims: Claims = {},
): { issuedTo: string | null; audience: string | null; userId: string | null } {
  return {
    // An API key has no client: what its claims call `client_id` is its audience.
    issuedTo: kind === 'api_key' ? null : text(claims.client_id),
    audience: Array.isArray(claims.aud) ? claims.aud.join(' ') : text(claims.aud),
    userId: text(claims.userId),
  };
}

/** RFC 7662 §2.2 for a JWT this server signed. */
function activeAnswer(payload: Claims): Record<string, unknown> {
  return {
    active: true,
    sub: payload.sub,
    // The client the token was issued to; its audience is `aud`.
    client_id: payload.client_id,
    aud: payload.aud,
    scope: payload.scope || '',
    exp: payload.exp,
    iat: payload.iat,
    iss: payload.iss,
    // Tenant/role context so an introspecting RS resolves the same
    // principal as a local JWT verify (org→tenant, sub→user).
    ...(payload.org ? { org: payload.org, org_id: payload.org_id } : {}),
    ...introspectedRoleClaims(payload),
    // The read-only demo tenant, carried across an exchange (demo-boundary.ts).
    ...(carriesDemoClaim(payload) ? { demo: true } : {}),
    // RFC 9449 §6.2 / RFC 8705 §3.2: surface the confirmation so an
    // introspecting RS can verify the sender constraint. `DPoP` only
    // for a key-bound token; a certificate-bound one stays `Bearer`.
    ...(payload.cnf ? { cnf: payload.cnf } : {}),
    token_type: (payload.cnf as { jkt?: unknown } | undefined)?.jkt ? 'DPoP' : 'Bearer',
  };
}
