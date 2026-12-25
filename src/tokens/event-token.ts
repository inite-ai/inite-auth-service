import type { ConfigService } from '@nestjs/config';
import { JWKS_KID } from '../common/jwks.service';

/** What a Security Event Token (RFC 8417) is built from. */
export interface EventTokenRequest {
  eventType: string;
  subject: string;
  audience: string[];
  claims?: Record<string, unknown>;
}

/**
 * The protected header of a security event token: `typ: secevent+jwt`, and
 * the `kid` of the active signing key as /.well-known/jwks.json publishes it
 * (JWT_ACTIVE_KID, read the way JwksService and the JwtModule read it), so a
 * receiver selects the key by `kid` during and after a rotation too.
 */
export function eventTokenHeader(config: ConfigService): {
  alg: 'RS256';
  kid: string;
  typ: 'secevent+jwt';
} {
  return { alg: 'RS256', kid: config.get<string>('JWT_ACTIVE_KID', JWKS_KID), typ: 'secevent+jwt' };
}

/** The claims of a security event token that are not set by name at signing. */
export function eventTokenClaims(
  request: EventTokenRequest,
  issuer: string,
): Record<string, unknown> {
  return {
    sub_id: { format: 'iss_sub', iss: issuer, sub: request.subject },
    events: { [request.eventType]: request.claims ?? {} },
  };
}

/** The PEM label of a PKCS#8 key, kept apart from the armour so this file holds no PEM header. */
const PKCS8_LABEL = 'PRIVATE KEY';

/** JWT_PRIVATE_KEY as PKCS#8 PEM, whether it was given as PEM, with `\n` escapes, or bare base64. */
export function normalizePem(pem: string): string {
  const trimmed = pem.trim().replace(/\\n/g, '\n');
  if (trimmed.includes('-----BEGIN')) return trimmed;
  const lines = trimmed.replace(/\s/g, '').match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${PKCS8_LABEL}-----\n${lines.join('\n')}\n-----END ${PKCS8_LABEL}-----`;
}
