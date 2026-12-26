import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { MetricsService } from '../common/metrics.service';
import { SettingsService } from '../common/settings/settings.service';
import { DPOP_SIGNING_ALGS, DpopProofError, DpopService, type DpopFailureReason } from './dpop.service';
import { refusalRecorded } from '../security-events/token-refusal';

/**
 * The DPoP proof of one token request, as the grants read it.
 *
 * `honoured` is DPOP_ENABLED: only then does a proof bind what is newly
 * issued. A proof is validated either way, because a refresh token that is
 * already bound keeps needing its key while the switch is off.
 */
export interface TokenRequestProof {
  jkt?: string;
  honoured: boolean;
}

/** Who is asking, for the audit row of a refused proof. */
export interface TokenRequestParty {
  client: { clientId: string; isPublic?: boolean | null; companyId?: string | null };
  ctx: { ip: string; userAgent: string };
  grantType: string;
}

/** The claims of an access token this server's own endpoints look at. */
interface PresentedToken {
  cnf?: unknown;
  client_id?: unknown;
  sub?: unknown;
}

type AuthScheme = 'bearer' | 'dpop';

/**
 * Where DPoP (RFC 9449) meets an HTTP request: the token endpoint (§5) and
 * this server's own protected resources (§7).
 *
 * Runtime settings: DPOP_ENABLED (a proof offered at the token endpoint binds
 * the tokens issued) and DPOP_REQUIRED_FOR_PUBLIC_CLIENTS (a public client
 * gets no token without one). A token that is bound stays bound whatever the
 * switches say.
 */
@Injectable()
export class DpopRequestService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly dpop: DpopService,
    private readonly config: ConfigService,
    private readonly settings: SettingsService,
    private readonly audit: OAuthAuditService,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * The proof of a token request: validated when present, demanded from a
   * public client when the operator requires it.
   */
  async tokenRequestProof(req: Request, party: TokenRequestParty): Promise<TokenRequestProof> {
    const honoured = this.settings.flag('DPOP_ENABLED');
    const proof = dpopHeader(req);
    // With the switch off a proof matters to one thing only: a refresh token
    // already bound to a key.
    if (!proof && !honoured) return { honoured };
    if (!proof) {
      if (party.client.isPublic === true && this.settings.flag('DPOP_REQUIRED_FOR_PUBLIC_CLIENTS')) {
        const error = new DpopProofError('missing', 'required for this client');
        await this.tokenRequestRefused(party, error.reason);
        throw refusalRecorded(error);
      }
      return { honoured };
    }
    if (!honoured && party.grantType !== 'refresh_token') return { honoured };
    try {
      const { jkt } = await this.dpop.validate(proof, 'POST', this.requestUrls(req));
      return { jkt, honoured };
    } catch (e: unknown) {
      await this.tokenRequestRefused(party, e instanceof DpopProofError ? e.reason : 'malformed');
      throw refusalRecorded(e);
    }
  }

  /** Audit a refused proof: the reason code, never the proof. */
  async tokenRequestRefused(party: TokenRequestParty, reason: DpopFailureReason): Promise<void> {
    this.metrics.tokenFailures.inc({ grant_type: party.grantType, reason: 'dpop_invalid' });
    await this.audit.record({
      event: 'token.failed.dpop_invalid',
      clientId: party.client.clientId,
      ...(party.client.companyId ? { sub: party.client.companyId } : {}),
      ip: party.ctx.ip,
      userAgent: party.ctx.userAgent,
      success: false,
      errorMessage: `dpop:${reason}`,
      metadata: { reason, grantType: party.grantType },
    });
  }

  /**
   * RFC 9449 §7 at this server's own endpoints. A token bound to a key
   * (`cnf.jkt`) is accepted only under the DPoP scheme with a proof from that
   * key over this request and this token; presented as a bearer token it is
   * refused (§7.2). The DPoP scheme with a token that is not bound is refused
   * too. Not gated by DPOP_ENABLED: a bound token stays bound.
   */
  async assertResourceRequest(req: Request, token: PresentedToken): Promise<void> {
    const scheme = authScheme(req);
    const jkt = boundKey(token);
    if (!jkt && scheme !== 'dpop') return;
    const reason = await this.resourceFailure(req, { scheme, jkt });
    if (!reason) return;

    await this.audit.record({
      event: 'resource.failed.dpop',
      clientId: typeof token.client_id === 'string' ? token.client_id : null,
      sub: typeof token.sub === 'string' ? token.sub : null,
      ip: req.ip ?? null,
      userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
      success: false,
      errorMessage: `dpop:${reason}`,
      metadata: { reason, path: req.path },
    });
    const error = reason === 'bearer_downgrade' || reason === 'not_bound' ? 'invalid_token' : 'invalid_dpop_proof';
    req.res?.setHeader(
      'WWW-Authenticate',
      `DPoP error="${error}", algs="${DPOP_SIGNING_ALGS.join(' ')}"`,
    );
    throw new UnauthorizedException({ error, error_description: `DPoP: ${reason}` });
  }

  private async resourceFailure(
    req: Request,
    presented: { scheme: AuthScheme | null; jkt: string | undefined },
  ): Promise<DpopFailureReason | 'bearer_downgrade' | 'not_bound' | null> {
    if (presented.scheme !== 'dpop') return 'bearer_downgrade';
    if (!presented.jkt) return 'not_bound';
    const proof = dpopHeader(req);
    if (!proof) return 'missing';
    try {
      await this.dpop.validate(proof, req.method, this.requestUrls(req), {
        accessToken: presentedToken(req),
        expectedJkt: presented.jkt,
      });
      return null;
    } catch (e: unknown) {
      if (e instanceof DpopProofError) return e.reason;
      throw e;
    }
  }

  /**
   * The URLs a proof's `htu` may name for this request: the request path under
   * each public origin this deployment is configured with. Outside production
   * the request's own Host is accepted as well, for local runs.
   */
  private requestUrls(req: Request): string[] {
    const path = (req.originalUrl ?? req.url ?? '').split('?')[0] ?? '';
    const origins = [
      this.config.get<string>('OIDC_ISSUER'),
      this.config.get<string>('JWT_ISSUER'),
      this.settings.raw('MTLS_ISSUER'),
    ].filter((origin): origin is string => typeof origin === 'string' && origin.length > 0);
    const urls = origins.map((origin) => `${origin.replace(/\/+$/, '')}${path}`);
    if (this.config.get<string>('NODE_ENV', 'development') !== 'production' && req.headers.host) {
      urls.push(`${req.protocol ?? 'http'}://${req.headers.host}${path}`);
    }
    return [...new Set(urls)];
  }
}

/** The `DPoP` header as sent; several fields arrive joined and fail validation. */
function dpopHeader(req: Request): string | undefined {
  const raw = req.headers['dpop'];
  const value = Array.isArray(raw) ? raw.join(',') : raw;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function authScheme(req: Request): AuthScheme | null {
  const scheme = /^(\S+)\s/.exec(req.headers.authorization ?? '')?.[1]?.toLowerCase();
  return scheme === 'bearer' || scheme === 'dpop' ? scheme : null;
}

function presentedToken(req: Request): string {
  return /^\S+\s+(\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
}

function boundKey(token: PresentedToken): string | undefined {
  const cnf = token.cnf;
  if (!cnf || typeof cnf !== 'object') return undefined;
  const jkt = (cnf as { jkt?: unknown }).jkt;
  return typeof jkt === 'string' && jkt.length > 0 ? jkt : undefined;
}

/** `Authorization: Bearer <t>` or `Authorization: DPoP <t>` (RFC 9449 §7.1). */
export function accessTokenFromHeader(req: Pick<Request, 'headers'>): string | null {
  return /^(?:Bearer|DPoP)\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null;
}
