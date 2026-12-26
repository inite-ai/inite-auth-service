import type { GenerateTokensInput } from './oauth-token-issuer.service';

/** `session.authAt` (epoch ms) as the stored time behind `auth_time`; null when the session has none. */
export function authTimeOf(authAt: number | undefined): Date | null {
  return typeof authAt === 'number' && Number.isFinite(authAt) && authAt > 0
    ? new Date(authAt)
    : null;
}

/** How the grant behind an authorization code was authenticated, as the code row kept it. */
export function codeAuthnContext(code: {
  amr: string[] | null;
  acrValues: string | null;
  passkeyAuthAt: Date | null;
  authTime: Date | null;
}): NonNullable<GenerateTokensInput['authnContext']> {
  return {
    amr: code.amr ?? [],
    acr: code.acrValues ?? undefined,
    passkeyAt: code.passkeyAuthAt,
    // OIDC Core §2: when the session that got the code was authenticated.
    authTime: code.authTime,
  };
}
