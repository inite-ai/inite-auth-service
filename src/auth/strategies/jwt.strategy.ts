import { Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth.service';
import { JwksService } from '../../common/jwks.service';
import { isSelfRegisteredClientId } from '../../oauth/oauth-scopes.registry';
import { carriesDemoClaim, isDemoPersonaUser } from '../demo-boundary';
import { passkeyAtFromClaims } from '../operator-assurance';
import { PrismaService } from '../../prisma/prisma.service';
import { SettingsService } from '../../common/settings/settings.service';
import { accessTokenFromHeader, DpopRequestService } from '../../oauth/dpop-request.service';
import {
  audienceIncludes,
  CLIENT_TOKEN_USE,
  SESSION_TOKEN_USE,
  TOKEN_USE_SINCE_KEY,
  withinLegacyGrace,
} from '../token-use';

/**
 * The claims we read off an incoming access token. Both user and machine
 * tokens flow through here; fields are optional because the two shapes differ.
 */
interface JwtPayload {
  userId?: string;
  scope?: unknown;
  scopes?: unknown;
  sub: string;
  aud?: string | string[];
  client_id?: string;
  companyId?: string;
  act?: unknown;
  demo?: unknown;
  amr?: unknown;
  auth_time?: unknown;
  token_use?: unknown;
  iat?: unknown;
  cnf?: unknown;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  /** This server's own identifier: the `aud` of a token meant for it. */
  private readonly issuer: string;

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly authService: AuthService,
    configService: ConfigService,
    jwksService: JwksService,
    @Optional() private readonly settings?: SettingsService,
    @Optional() private readonly prisma?: PrismaService,
    // Optional: unit fixtures build the strategy without it; a token bound
    // to a key is then refused outright (assertSenderConstraint).
    @Optional() private readonly dpop?: DpopRequestService,
  ) {
    const publicKey = configService.get<string>('JWT_PUBLIC_KEY');
    const secret = configService.get<string>('JWT_SECRET');
    const nodeEnv = configService.get<string>('NODE_ENV', 'development');

    if (nodeEnv === 'production' && !publicKey) {
      throw new Error(
        'JWT_PUBLIC_KEY must be set in production. HS256 fallback is dev-only.',
      );
    }
    if (!publicKey && !secret) {
      throw new Error('Either JWT_PUBLIC_KEY or JWT_SECRET must be set');
    }

    super({
      // `Bearer`, or `DPoP` for a token bound to a key (RFC 9449 §7.1).
      jwtFromRequest: accessTokenFromHeader,
      passReqToCallback: true,
      ignoreExpiration: false,
      // Explicit allow-list — passport-jwt rejects any other alg
      // including "none". Single-entry list per environment so a
      // downgrade attack (RS256-token-presented-as-HS256) can't sign
      // with the public key as if it were a shared secret.
      algorithms: publicKey ? ['RS256'] : ['HS256'],
      // Only tokens this server signed for itself as issuer.
      issuer: configService.get<string>('JWT_ISSUER', 'http://localhost:3002'),
      // RS256: resolve the verification key by the token's kid header, so a
      // token signed by any published (active/next/prev) key validates during
      // a rotation overlap. HS256 dev mode uses the static shared secret.
      ...(publicKey
        ? {
            secretOrKeyProvider: (
              _req: unknown,
              rawJwt: string,
              done: (err: unknown, key?: string) => void,
            ) => done(null, jwksService.verificationKeyForToken(rawJwt) ?? publicKey),
          }
        : // `secret` is provably present here: the constructor throws above
          // when both `publicKey` and `secret` are missing, and this branch
          // only runs when `publicKey` is falsy.
          { secretOrKey: secret! }),
    });
    this.issuer = configService.get<string>('JWT_ISSUER', 'http://localhost:3002');
  }

  async validate(req: Request, payload: JwtPayload) {
    await this.assertSenderConstraint(req, payload);
    return this.principalOf(payload);
  }

  /**
   * RFC 9449 §7: a token bound to a key needs the DPoP scheme and a proof
   * from that key; as a bearer token it is refused (§7.2).
   */
  private async assertSenderConstraint(req: Request, payload: JwtPayload): Promise<void> {
    if (this.dpop) return this.dpop.assertResourceRequest(req, payload);
    const bound = typeof (payload.cnf as { jkt?: unknown } | undefined)?.jkt === 'string';
    if (bound || /^dpop\s/i.test(req.headers?.authorization ?? '')) {
      throw new UnauthorizedException();
    }
  }

  private async principalOf(payload: JwtPayload) {
    // A demo token is a pass for the products, never a sign-in here
    // (demo-boundary.ts). Refused before either branch: an exchanged demo
    // token has dropped its userId and would otherwise read as a machine.
    if (carriesDemoClaim(payload)) {
      throw new UnauthorizedException();
    }

    // A machine is one by a positive mark, never by a missing field: an ID
    // token, a logout token and an event token have no userId either, and
    // none of them is a credential here (token-use.ts).
    if (!payload.userId) {
      if (!this.isClientToken(payload)) throw new UnauthorizedException();
      return machinePrincipal(payload);
    }

    const tokenUse = this.userTokenUse(payload);
    const user = await this.authService.validateUser(payload.userId);
    // The account as well as the claim: a token of a demo persona that does
    // not say `demo` is refused all the same.
    if (!user || isDemoPersonaUser(user)) {
      throw new UnauthorizedException();
    }

    return {
      kind: 'user' as const,
      userId: user.id,
      did: user.did,
      email: user.email,
      metadata: user.metadata,
      scope: normalizeScope(payload.scope ?? payload.scopes),
      clientId: payload.client_id ?? null,
      // The passkey ceremony this token states, for the operator rule.
      passkeyAt: passkeyAtFromClaims(payload),
      tokenUse,
      authResource: tokenUse === 'access' ? await this.isAuthResourceToken(payload) : undefined,
      actor: actorOf(payload.act),
    };
  }

  private legacyGrace(payload: JwtPayload): boolean {
    return withinLegacyGrace(this.settings?.raw(TOKEN_USE_SINCE_KEY), payload.iat);
  }

  /** A client_credentials token: marked, has a client and is not an exchange. */
  private isClientToken(payload: JwtPayload): boolean {
    if (typeof payload.client_id !== 'string' || payload.act !== undefined) return false;
    if (payload.token_use === CLIENT_TOKEN_USE) return true;
    return payload.token_use === undefined && this.legacyGrace(payload);
  }

  /**
   * `session`: Auth's own token, marked and addressed to this issuer (or the
   * unmarked shape it had before, inside the upgrade grace: no audience and
   * no client). Everything else that names a person is an access token made
   * for some client.
   */
  private userTokenUse(payload: JwtPayload): 'session' | 'access' {
    if (payload.token_use === SESSION_TOKEN_USE) {
      if (!audienceIncludes(payload.aud, this.issuer) || payload.client_id !== undefined) {
        throw new UnauthorizedException();
      }
      return 'session';
    }
    if (payload.token_use !== undefined) throw new UnauthorizedException();
    if (payload.aud === undefined && payload.client_id === undefined) {
      if (this.legacyGrace(payload)) return 'session';
      throw new UnauthorizedException();
    }
    return 'access';
  }

  /**
   * An access token a first-party product asked for with `resource=<issuer>`.
   * The client row is read on every request: never a self-registered client,
   * never one that is no longer active or first-party.
   */
  private async isAuthResourceToken(payload: JwtPayload): Promise<boolean> {
    const clientId = payload.client_id;
    if (!this.prisma || typeof clientId !== 'string' || isSelfRegisteredClientId(clientId)) return false;
    if (!audienceIncludes(payload.aud, this.issuer) || payload.act !== undefined) return false;
    const client = await this.prisma.oAuthClient.findUnique({
      where: { clientId },
      select: { active: true, firstParty: true, suspendedAt: true },
    });
    // A suspended client's tokens are no credential here (oauth/client-suspension.ts).
    return client?.active === true && client.firstParty === true && !client.suspendedAt;
  }
}

/** The acting party a person's token names (RFC 8693 `act`), for access/principal.ts. */
function actorOf(act: unknown): { sub: string | null; clientId: string | null } | null {
  if (!act || typeof act !== 'object') return null;
  const { sub, client_id: clientId } = act as { sub?: unknown; client_id?: unknown };
  return {
    sub: typeof sub === 'string' ? sub : null,
    clientId: typeof clientId === 'string' ? clientId : null,
  };
}

function machinePrincipal(payload: JwtPayload) {
  const scope = normalizeScope(payload.scope ?? payload.scopes);
  return {
    kind: 'machine' as const,
    sub: payload.sub,
    // The client the token was issued to, never its audience.
    clientId: payload.client_id ?? null,
    audience: payload.aud ?? null,
    companyId: payload.companyId ?? null,
    scope,
    // Told apart so no admin guard reads either as a provisioned service
    // (admin-scope.ts): a self-registered client, and an exchanged token,
    // which names another party's subject and has dropped its userId.
    dynamicClient: isSelfRegisteredClientId(payload.client_id) || isSelfRegisteredClientId(payload.sub),
    delegated: payload.act !== undefined,
  };
}

/**
 * Coerce the assorted scope shapes we see in the wild into a Set:
 *  - space-separated string (OAuth core)
 *  - already an array (some internal codepaths use `scopes: string[]`)
 *  - empty / missing → empty Set
 */
function normalizeScope(input: unknown): Set<string> {
  if (!input) return new Set();
  if (Array.isArray(input)) return new Set(input.filter((s) => typeof s === 'string'));
  if (typeof input === 'string') {
    return new Set(input.split(/\s+/).filter(Boolean));
  }
  return new Set();
}
