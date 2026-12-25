import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import * as jose from 'jose';
import { firstPartyToken } from '../auth/first-party-token';
import { SettingsService } from '../common/settings/settings.service';
import { DEMO_TOKEN_TTL_SECONDS } from '../oauth/demo-grant';
import { accessTokenClaims } from './access-token-claims';
import { clientTokenClaims } from './client-token-claims';
import { delegatedTokenClaims } from './delegated-token-claims';
import { demoTokenClaims } from './demo-token-claims';
import { eventTokenClaims, eventTokenHeader, normalizePem } from './event-token';
import { idTokenClaims } from './id-token-claims';
import { tokenIssuer } from './issuer';
import { LOGOUT_TOKEN_TTL_S, logoutTokenClaims } from './logout-token-claims';
import type {
  AccessTokenRequest,
  ClientTokenRequest,
  DelegatedTokenRequest,
  DemoTokenRequest,
  EventTokenRequest,
  IdTokenRequest,
  LogoutTokenRequest,
  SessionTokenRequest,
} from './token-kinds';

/** Stands in where a caller has no JwtService to give (it signs event tokens only). */
const NO_JWT_SERVICE = {
  sign: () => {
    throw new Error('TokenMintService was built without a JwtService');
  },
} as unknown as JwtService;

/**
 * The one place a token of this server is built and signed.
 *
 * Every kind (token-kinds.ts) has one method. A method takes what its caller
 * resolved — who, for which client, with which scope, for how long — and
 * does the rest: assembles the claims with the kind's builder, sets the
 * registered claims and the header, and signs. Nothing else in the service
 * calls `JwtService.sign` or `jose.SignJWT` (eslint.config.mjs keeps it so).
 *
 * It does not decide whether a token may be issued: every refusal (a disabled
 * account, an unverified address, a demo persona, a client's limits) stays
 * with the caller, before it gets here. It does not verify tokens either.
 *
 * Keys: JWT tokens are signed by the JwtService as src/app.module.ts
 * registers it (algorithm, key, key id, default issuer); the security event
 * token is signed with JWT_PRIVATE_KEY through `jose`, as before.
 */
@Injectable()
export class TokenMintService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    @Inject(SettingsService) private readonly settings: SettingsService | undefined,
  ) {}

  /**
   * The same service for a caller built outside Nest (the unit suite builds
   * services by constructor): over the JwtService, configuration and settings
   * that caller was given.
   */
  static over(deps: {
    jwt?: JwtService;
    config: ConfigService;
    settings?: SettingsService;
  }): TokenMintService {
    return new TokenMintService(deps.jwt ?? NO_JWT_SERVICE, deps.config, deps.settings);
  }

  /** The `iss` of every token, read at signing. */
  issuer(): string {
    return tokenIssuer(this.config);
  }

  /** The first-party token of a sign-in: `aud` is this issuer (first-party-token.ts). */
  session(request: SessionTokenRequest): string {
    const audience = this.issuer();
    const { payload, expiresIn } = firstPartyToken(this.settings, request.user, {
      authn: request.authn,
      audience,
    });
    return this.jwt.sign(payload, { expiresIn });
  }

  /** A person's access token (access-token-claims.ts). */
  access(request: AccessTokenRequest): string {
    const { grant, signing, org } = request;
    return this.jwt.sign(accessTokenClaims(grant, signing, org), {
      expiresIn: signing.accessTokenTtl,
      // RFC 8707: bind the access-token audience to the requested
      // resource when present; otherwise default to the clientId.
      audience: grant.audience ?? grant.clientId,
      issuer: this.issuer(),
    });
  }

  /** The ID token of a user grant: `aud` is always the client (id-token-claims.ts). */
  id(request: IdTokenRequest): string {
    const { grant, signing, org } = request;
    return this.jwt.sign(idTokenClaims(grant, signing, org), {
      expiresIn: signing.accessTokenTtl,
      audience: grant.clientId,
      issuer: this.issuer(),
    });
  }

  /** A client_credentials token (client-token-claims.ts). */
  client(request: ClientTokenRequest): string {
    const issuer = this.issuer();
    // Seconds as a number: jsonwebtoken reads a unitless string as ms.
    return this.jwt.sign(clientTokenClaims(request, issuer), {
      expiresIn: request.ttl,
      audience: request.audience,
      issuer,
    });
  }

  /** An RFC 8693 exchanged token (delegated-token-claims.ts). */
  delegated(request: DelegatedTokenRequest): string {
    return this.jwt.sign(delegatedTokenClaims(request), {
      expiresIn: request.ttl,
      audience: request.audience,
      issuer: this.issuer(),
    });
  }

  /** The two-hour token of a demo persona, for the product's own client (demo-token-claims.ts). */
  demo(request: DemoTokenRequest): string {
    return this.jwt.sign(demoTokenClaims(request), {
      expiresIn: DEMO_TOKEN_TTL_SECONDS,
      audience: request.client.clientId,
      issuer: this.issuer(),
    });
  }

  /** An OIDC back-channel logout token for one relying party (logout-token-claims.ts). */
  logout(request: LogoutTokenRequest): string {
    return this.jwt.sign(logoutTokenClaims(request), {
      issuer: this.issuer(),
      audience: request.audience,
      expiresIn: LOGOUT_TOKEN_TTL_S,
    });
  }

  /**
   * A signed Security Event Token (RFC 8417) for a CAEP/RISC event
   * (event-token.ts). Signed with the active RS256 signing key and carrying
   * its `kid`, so receivers verify against the same /.well-known/jwks.json as
   * normal tokens. Null in
   * HS256/dev mode: without a private key no event token is signed.
   */
  async event(request: EventTokenRequest): Promise<{ jwt: string; jti: string } | null> {
    const privateKeyPem = this.config.get<string>('JWT_PRIVATE_KEY');
    if (!privateKeyPem) return null; // HS256/dev mode — no SET signing

    const issuer = this.issuer();
    const jti = crypto.randomUUID();
    const key = await jose.importPKCS8(normalizePem(privateKeyPem), 'RS256');

    const jwt = await new jose.SignJWT(eventTokenClaims(request, issuer))
      .setProtectedHeader(eventTokenHeader(this.config))
      .setIssuer(issuer)
      .setSubject(request.subject)
      .setAudience(request.audience)
      .setIssuedAt()
      .setJti(jti)
      .sign(key);

    return { jwt, jti };
  }
}
