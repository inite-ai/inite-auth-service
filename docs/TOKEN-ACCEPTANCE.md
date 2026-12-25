# Which token opens what

Every token this server issues is signed with the same key set and issuer. The
signature says "INITE Auth made this"; two claims say what it was made *for*,
and the verifier reads them (`src/auth/token-use.ts`).

| Token | Marked by | Opens at this server |
|---|---|---|
| First-party session token (what a sign-in hands the login, account and admin pages) | `token_use: "session"`, `aud` = the issuer | Auth's own endpoints |
| User access token issued to a client | `userId` + `client_id`, `aud` = the client or its RFC 8707 resource | `GET /v1/oauth/userinfo` only; plus the self-service routes below when it was asked for with `resource=<issuer>` by a first-party client |
| `client_credentials` token | `token_use: "client"` | The machine doors only: SCIM, partner roles, app orgs, storefront orgs, and the admin routes a marked machine operator holds a scope for |
| Exchanged token (RFC 8693) | `token_use: "exchange"`, `act` | Nothing here; not exchangeable again |
| ID token, logout token, security event token | — | Nothing |

Revocation keeps its RFC 7009 semantics.

## Introspection (RFC 7662)

`POST /v1/oauth/introspect` answers `active: true` for three kinds of token
and for an API key: a person's access token, a `client_credentials` token and
an exchanged token. A session token, an ID token, a logout token, a security
event token and a demo token answer `{"active": false}`, as does a token whose
client is suspended or whose account is disabled or gone.

In the answer `client_id` is the client the token was issued to and `aud` is
its audience. (Until this rule `client_id` held the audience and there was no
`aud`.)

The caller rule: a caller is told a token is active only when the token names
it — its audience includes the caller (the caller's client id, or a URL on the
origin of one of the caller's redirect URIs), or it was issued to the caller —
and the caller authenticated with a secret. The runtime setting
`INTROSPECTION_CALLER_RULE_MODE` (Admin → Settings) decides what a mismatch
does: `observe` (the default) answers as before and records it, `enforce`
answers `{"active": false}`. Every answer is a `token.introspected` security
event and a count in `oauth_token_introspections_total`; before switching to
`enforce`, look for `details.verdict = active_caller_mismatch`.

## Upgrade grace

Tokens signed by the previous release carry no marker and live at most one
hour. Migration `0039` records when the upgrade ran; an unmarked first-party
token (no `aud`, no `client_id`) or machine token is still read by its old
shape only if it was signed no later than 15 minutes after that moment, and
only for two hours after it. After that the old shape is never read.

## A product calling Auth for the signed-in person

A first-party product may call these routes with an access token whose `aud`
includes the issuer:

- `GET /v1/auth/identity/me`, `PUT /v1/auth/identity/profile`
- `GET /v1/auth/session/active`, `DELETE /v1/auth/session/:sessionId`, `DELETE /v1/auth/session`
- `GET /v1/auth/passkey/list`

To get such a token: an operator adds the issuer URL to the client's
`allowedAudiences` (together with every audience it already uses), and the
product asks for a second token with `resource=<issuer>`. A self-registered
or metadata-document client is never given one. Changing a password,
adding or deleting a passkey, consent, and the admin API are done on Auth's
own pages, with Auth's own session.

## Machine operators

A `client_credentials` client may call the admin API only as an explicit
machine operator (`src/admin/machine-operator.ts`):

1. it is first-party, not self-registered, active;
2. it carries the `machineOperator` mark, set by a platform operator on a
   fresh passkey session (`PUT /v1/admin/oauth-clients/:id`);
3. the route names the granular scope that opens it, and both the token and
   the client row hold that scope;
4. the call is written to the audit log as `admin.machine_operator`, with the
   client as actor.

| Scope | Routes |
|---|---|
| `admin:stats:read` | `GET /v1/admin/stats` |
| `admin:users:read` | `GET /v1/admin/users`, `GET /v1/admin/users/:userId` |
| `admin:clients:read` | `GET /v1/admin/oauth-clients`, `GET /v1/admin/oauth-clients/:clientId` |
| `admin:audit:read` | `GET /v1/admin/audit-log`, `GET /v1/admin/audit-log/export` |
| `admin:settings:read` | `GET /v1/admin/settings` |

Every other admin route is closed to machines: all writes, every setting,
role changes, client edits (its own mark and scopes included). The catch-all
`admin` scope is a person's scope and is never issued on `client_credentials`.
SCIM (`scim:read`, `scim:write`) needs the same mark.

Product scopes of machine clients (Brain, Billing, customer lane, app orgs,
partner roles) are not affected by the mark.

## Operator power through a connected client

`platform_role`, the platform role words and the `admin` scope are put in a
person's token only for a client marked `operatorClaims`. Never for a
self-registered client or one holding the device grant. See
[OPERATOR-PASSKEY.md](OPERATOR-PASSKEY.md).

## What a self-registered client can get

- With a person's approval (authorization code, device flow): the scopes of
  open registration (`dcrSupportedScopes()`), for a registered resource it
  names (RFC 8707); never this server itself; never operator claims.
- With no person (`client_credentials`): `openid`, `wallet:pay`,
  `billing:account`, for a registered resource.
- It is shown on the consent screen as unverified, with the host it redirects
  to and without its logo; its name may not read as one of the deployment's
  own applications; registrations are capped per address and per day
  (`DCR_DAILY_CAP_PER_ADDRESS`, `DCR_DAILY_CAP`).

## Refresh tokens

Rotation on every use; a replay outside the reuse grace revokes every live
refresh token of that person for that client. A family ends
`REFRESH_ABSOLUTE_LIFETIME` (90 days, first-party) or
`REFRESH_ABSOLUTE_LIFETIME_THIRD_PARTY` (30 days, everyone else) after the
sign-in, however often it was refreshed. For a public client the reuse grace
answers only the address and user agent the rotation came from.
