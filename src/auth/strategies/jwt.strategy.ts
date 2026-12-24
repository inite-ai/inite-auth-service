import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth.service';
import { JwksService } from '../../common/jwks.service';
import { isDynamicClientId } from '../../oauth/oauth-scopes.registry';
import { carriesDemoClaim, isDemoPersonaUser } from '../demo-boundary';
import { passkeyAtFromClaims } from '../operator-assurance';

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
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    private readonly jwksService: JwksService,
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
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      // Explicit allow-list — passport-jwt rejects any other alg
      // including "none". Single-entry list per environment so a
      // downgrade attack (RS256-token-presented-as-HS256) can't sign
      // with the public key as if it were a shared secret.
      algorithms: publicKey ? ['RS256'] : ['HS256'],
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
  }

  async validate(payload: JwtPayload) {
    // A demo token is a pass for the products, never a sign-in here
    // (demo-boundary.ts). Refused before either branch: an exchanged demo
    // token has dropped its userId and would otherwise read as a machine.
    if (carriesDemoClaim(payload)) {
      throw new UnauthorizedException();
    }

    // M2M (client_credentials) tokens don't carry a userId — they
    // represent a backend service, not a person. Surface them as a
    // distinct `kind: 'machine'` principal so downstream guards
    // (e.g. AdminGuard) can authorize off the `scope` claim instead
    // of falling through to the user-lookup path which would 401.
    if (!payload.userId) return machinePrincipal(payload);

    const user = await this.authService.validateUser(payload.userId);
    // The account as well as the claim: a token of a demo persona that does
    // not say `demo` is refused all the same.
    if (!user || isDemoPersonaUser(user)) {
      throw new UnauthorizedException();
    }

    return {
      kind: 'user',
      userId: user.id,
      did: user.did,
      email: user.email,
      metadata: user.metadata,
      scope: normalizeScope(payload.scope ?? payload.scopes),
      clientId: payload.client_id ?? null,
      // The passkey ceremony this token states, for the operator rule.
      passkeyAt: passkeyAtFromClaims(payload),
    };
  }
}

function machinePrincipal(payload: JwtPayload) {
  const scope = normalizeScope(payload.scope ?? payload.scopes);
  const aud = Array.isArray(payload.aud) ? payload.aud[0] : payload.aud;
  return {
    kind: 'machine',
    sub: payload.sub,
    clientId: aud ?? payload.client_id ?? null,
    audience: payload.aud ?? null,
    companyId: payload.companyId ?? null,
    scope,
    // Told apart so no admin guard reads either as a provisioned service
    // (admin-scope.ts): a self-registered client, and an exchanged token,
    // which names another party's subject and has dropped its userId.
    dynamicClient: isDynamicClientId(payload.client_id) || isDynamicClientId(payload.sub),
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
