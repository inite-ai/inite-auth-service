# Operator power needs a recent passkey

A platform operator is an account whose own row says so (`users.metadata`:
`isSuperadmin: true` or the `superadmin` role; see
[ROLES-CLAIMS.md](ROLES-CLAIMS.md)). By default such an account is an operator
in every token and at the admin API, however it signed in.

With the runtime setting `OPERATOR_REQUIRES_PASSKEY` turned on, the account is
an operator only while a **passkey (WebAuthn) ceremony no older than
`OPERATOR_PASSKEY_MAX_AGE`** stands behind the session or grant. Without one it
is an ordinary user everywhere: it can sign in, use products and manage its
own organisations as before; only the operator power is missing.

No outside access proxy is involved: the rule is enforced by the issuer.

## Settings (Admin → Settings → Platform operators)

| Setting | Type | Default | Meaning |
|---|---|---|---|
| `OPERATOR_REQUIRES_PASSKEY` | flag | off | Turns the rule on. |
| `OPERATOR_PASSKEY_MAX_AGE` | duration | `12h` | How old the last passkey ceremony may be (at most `7d`). |
| `OPERATOR_TOKEN_TTL` | duration | `10m` | Longest lifetime of a token that says "operator" while the rule is on (at most `1h`). The shorter of this and the usual TTL applies. |

Set them in the admin panel, not in the environment: the lock-out guard below
runs only on a write through the settings API.

## What counts as a passkey sign-in

- Signing in with a passkey (`POST /v1/auth/passkey/authentication/verify`).
- A passkey step-up of a session that was started another way:
  `POST /v1/auth/passkey/step-up/options`, then
  `POST /v1/auth/passkey/step-up/verify` with the assertion. Both need the
  signed-in session (or its first-party token). The passkey must belong to the
  same account: a step-up never changes who is signed in. The session id is
  regenerated, `amr` gains `fido` (and `mfa` when the authenticator verified
  the user), and the time of the ceremony is recorded.

The ceremony's time travels with the grant: session → authorization code or
device authorization → refresh token (`passkeyAuthAt`). A ceremony counts only
for the account that performed it, and only while the session still says
`fido`.

## What a token says

With the rule on, for an operator account:

| Grant | Fresh passkey behind it | Otherwise |
|---|---|---|
| `authorization_code` | `platform_role: "superadmin"`, the platform words in `roles`, the `admin` scope if asked; plus `amr` and `auth_time` (the ceremony's time); lifetime at most `OPERATOR_TOKEN_TTL` | An ordinary user's token: no `platform_role`, no `admin`/`superadmin` in `roles`, no `admin` scope; usual lifetime |
| `refresh_token` | The same, while the original ceremony is still within the age. A refresh does not renew the ceremony. | The claim is dropped from that refresh on. The `admin` scope is gone from the grant for good; a new authorization after a step-up brings it back. |
| Device flow (`device_code`) | As `authorization_code`, read from the session that approved the device | Ordinary user's token |
| Token exchange (RFC 8693) | The subject token must itself say `platform_role` and state a fresh ceremony (`amr` ∋ `fido`, `auth_time`); the exchanged token carries all three and lives at most `OPERATOR_TOKEN_TTL` | `platform_role`, the platform words in `roles` and the `admin` scope are not carried over |
| `client_credentials` | Unchanged: a machine token has no person and never carried `platform_role` | |

The id token follows the access token. Tokens issued before the rule was
turned on keep what they say until they expire (at most the usual access-token
lifetime); their refresh tokens carry no ceremony, so the next refresh is an
ordinary user's.

Resource servers need no change to benefit: they keep reading
`platform_role`. One that wants its own, stricter window can check
`auth_time` and `amr` on the token.

## Agents, CLIs and MCP clients

An operator's power travels only through a client marked to carry it
(`operatorClaims` on the client row, off by default, set by a platform
operator on a fresh passkey session; see `src/oauth/operator-client.ts`). A
self-registered client and a client holding the device grant never carry it:
an operator who connects such an assistant, CLI or MCP client gives it their
person, not their power. The deployment's own confidential applications were
marked when the column was added.

For a marked client, with the rule on:

- it gets the operator claim only if the browser session that approved it
  (consent screen or device verification page) had a fresh passkey sign-in;
- its access token lives at most `OPERATOR_TOKEN_TTL`, and each refresh
  re-reads the age of that one ceremony;
- once the ceremony is older than `OPERATOR_PASSKEY_MAX_AGE`, the refreshed
  token is an ordinary user's, and operator tools at the resource server stop
  answering. To continue, sign in with a passkey (or step up) and connect the
  client again.

There is no long-lived operator credential for an agent, by design.

## Auth's own admin panel and admin API

The same rule. A person who is an operator is admitted to `/v1/admin/*` only
on a token that states a fresh passkey ceremony; otherwise the answer is

```
HTTP/1.1 403 Forbidden
WWW-Authenticate: Bearer error="insufficient_user_authentication", acr_values="phr", max_age=43200

{ "error": "passkey_step_up_required", "acr_values": "phr", "max_age": 43200, ... }
```

and the admin page shows a "Confirm with your passkey" prompt instead of the
panel. Company-scoped admins are not operators and are not affected. Machine
tokens with the `admin` scope are not affected either: keep those clients few,
and their secrets rotated.

The organisation endpoints outside the admin API let an operator act in any
organisation. Under the rule that bypass also needs the fresh passkey; without
it the operator is checked like any other member, by their own memberships.

## Turning it on

1. Each operator registers a passkey on their account page (Account →
   Security), ideally two (a second device or a hardware key).
2. An operator signs in with the passkey (or uses the prompt/step-up), opens
   Admin → Settings → Platform operators and turns on
   `OPERATOR_REQUIRES_PASSKEY`.

The write is refused unless both hold:

- the admin doing it is a person in a fresh passkey session (403
  `passkey_step_up_required` otherwise; a machine token cannot turn it on);
- at least one superadmin account has a registered passkey (400 otherwise).

Turning it off is never refused.

Before turning it on, look through each operator's registered passkeys
(Admin → Users) and remove any that should not be there: from then on a
passkey is what makes an operator.

While the rule is on, an operator account can add a passkey only from a
session that already has a fresh passkey sign-in (403
`passkey_step_up_required` otherwise). Without that, a password would be
enough again: sign in, add a passkey, step up with it. So:

- an operator who has lost their last passkey is an ordinary user until
  another operator helps or the break-glass below is used;
- an account that is about to be made an operator registers its passkey
  first, while it is still an ordinary account, and is promoted afterwards.

## Break-glass

There is no endpoint that bypasses the rule. If every operator has lost their
passkeys while the rule is on, somebody with access to the server's database
turns it off there:

```sql
DELETE FROM app_settings WHERE key = 'OPERATOR_REQUIRES_PASSKEY';
```

Running instances pick the change up within 30 seconds (the settings snapshot
is re-read on that interval); no restart is needed. If the flag was set in the
environment instead (not recommended), remove it there and restart. Then sign
in, register a passkey, and turn the rule back on from the admin panel.

`npm run create-admin` creates a superadmin account with a password; under the
rule that account is an ordinary user until it has a passkey, so it is not a
way around the rule either.
