# @inite/auth-resource

Server-side access-token verification for INITE resource services
(verticals: brain, inbox, …). The browser SDK is `@inite/auth-sdk`; this
package is its backend counterpart.

- JWT verification against the IdP's remote JWKS (RS256, kid-rotation aware).
- `iss` / `aud` / `exp` enforcement — a token minted for another vertical never passes.
- Shared tenant/user mapping: `org` claim → tenant, `sub` → user; M2M tokens
  (no `org`) map `sub` → tenant.
- RFC 7662 introspection fallback for opaque credentials (API keys).
- NestJS guard + `@RequireScopes()` decorator via the `./nest` subpath.

## Usage (framework-free)

```ts
import { createTokenVerifier } from '@inite/auth-resource';

const verifier = createTokenVerifier({
  issuer: 'https://auth.inite.ai',
  audience: 'brain',
  // Optional: verify opaque API keys through the IdP
  introspection: {
    clientId: process.env.OAUTH_CLIENT_ID!,
    clientSecret: process.env.OAUTH_CLIENT_SECRET!,
  },
});

const principal = await verifier.verify(bearerToken);
// principal.tenantId  — org (companyId) for user tokens, sub for M2M
// principal.userId    — set only for user-bound tokens
// principal.scopes / roles / entitlements / actor
```

## Usage (NestJS)

```ts
import { IniteAuthResourceModule, IniteResourceGuard, RequireScopes } from '@inite/auth-resource/nest';

@Module({
  imports: [
    IniteAuthResourceModule.forRoot({
      issuer: process.env.AUTH_SERVICE_ISSUER!,
      audience: 'brain',
    }),
  ],
})
export class AppModule {}

@UseGuards(IniteResourceGuard)
@RequireScopes('brain:read')
@Get('search')
search(@Req() req: AuthenticatedRequest) {
  return this.service.search(req.initeAuth!.tenantId, req.initeAuth!.userId);
}
```

## Errors

Every failure throws `TokenVerificationError` with a stable `code`:
`invalid_token`, `unsupported_credential` (opaque credential without
introspection configured), `introspection_unavailable`, `token_revoked`
(the revocation feed lists the token's subject or client after its `iat`),
`revocation_unavailable` (a `sensitive` verifier whose feed has not answered
for longer than the grace).

## Revocation

A verified JWT is also checked against INITE Auth's revocation feed
(`GET <issuer>/v1/oauth/revocations`, `docs/REVOCATION.md` in
inite-auth-service): a token signed before its account was disabled, its
sessions were ended or its client was suspended is refused within seconds
instead of at `exp`. It is on by default and needs no configuration; the list
is kept in memory and refreshed on demand every few seconds.

```ts
createTokenVerifier({
  issuer,
  audience: 'billing',
  // Money or operator power: refuse rather than guess when the feed has
  // not answered for longer than its grace. Default: admit and report.
  revocation: { sensitive: true, onStale: (s) => metrics.staleFeed.inc() },
});
```

`createRevocationReader({ issuer })` is the reader on its own, for a service
with its own verifier: `await reader.check(claims, { sensitive })` answers
`{ refused, why, stale }`.
