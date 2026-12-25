import type { ConfigService } from '@nestjs/config';

/**
 * The `iss` of every token this server signs, and what a token says wherever
 * it names this server (the session token's `aud`, an agent's did:web, a
 * security event's `sub_id.iss`). JWT_ISSUER, and its default, are read here
 * and nowhere else: by minting, by the JwtModule registration
 * (src/app.module.ts) and by the verifiers.
 */
export function tokenIssuer(config: ConfigService): string {
  return config.get<string>('JWT_ISSUER', 'http://localhost:3002');
}
