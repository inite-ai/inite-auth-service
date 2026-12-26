# Revocation: how fast access ends everywhere

An access token is a signed statement, good until its `exp`. Disabling the
account, ending its sessions or suspending the client changes nothing inside
a token already issued, so a resource server that only checks the signature
goes on admitting it for the rest of its lifetime (`JWT_ACCESS_TOKEN_EXPIRY`).
The revocation feed closes that window to seconds.

## What is published

```
GET /v1/oauth/revocations[?since=<cursor>]
```

```json
{
  "epoch": "K5e_rg_IxvGD",
  "cursor": "K5e_rg_IxvGD.17",
  "reset": false,
  "more": false,
  "poll_seconds": 5,
  "fail_closed_after_seconds": 60,
  "entries": [
    { "k": "sub", "h": "<sha256 hex of 'sub:<the token's sub>'>", "nbf": 1766700001, "reason": "account_disabled" },
    { "k": "client", "h": "<sha256 hex of 'client:<client id>'>", "nbf": 1766700300, "reason": "client_suspended" }
  ]
}
```

The rule for a reader is one line: **refuse a token whose `iat` is less than
the `nbf` listed for its `sub`, its `client_id` (or `azp`), or the client in
`act`.** A token without `iat` is older than every entry.

| What happened | Written by | `k` | `nbf` |
|---|---|---|---|
| An account is disabled (`reason: account_disabled`) | `AccountStateService.disable`, `signalDisabled` | `sub` | the second after now: every token of the account is behind it |
| An account's sessions are ended and it goes on: password reset or change, e-mail change, an operator's revoke-sessions (`sessions_ended`) | `AccountStateService.endSessions` | `sub` | this second: the sign-in that follows is not behind it |
| An authorization code is presented a second time (`sessions_ended`): the refresh tokens of the grant are revoked, and the access tokens its first redemption issued are ended here. The feed names an account or a client, never one grant, so the mark is the account's; its other applications get a new access token from their own refresh tokens, which stand | `refuseUnclaimedCode` (`oauth/code-claim-failure.ts`) | `sub` | the second after now: the token issued in the second of the replay is behind it |
| A client is suspended (`client_suspended`) | `ClientSuspensionService.suspend` | `client` | the second after now |

Auth reads its own list where it takes a token it signed as input: a
`subject_token` or `actor_token` of a token exchange (RFC 8693) that a
resource server would refuse by this rule is refused there too, as is one
signed before the account's sessions were last ended
(`oauth/exchange-party.service.ts`). While the store cannot be read, the
exchange is refused.

An entry stays after the account is enabled or the client resumed: tokens
signed before the mark stay refused, tokens signed after it are good. Entries
are kept for 400 days.

Entries are hashes. A reader holds the token and hashes the token's own
`sub`; the list by itself names nobody, which is why it is read like the JWKS.
`REVOCATION_FEED_REQUIRES_CLIENT` (Admin → Settings → Tokens) makes the route
ask for a confidential client's id and secret (HTTP Basic); turn it on only
when every resource server has one. Credentials that are sent are always
checked.

`since` is the `cursor` of the last answer: the reader gets only what changed.
`reset: true` means "replace what you hold" (a first read, or the list was
rebuilt under a new `epoch`); `more: true` means ask again at once.

## How fast

A reader refreshes on demand: a check that finds its copy older than
`poll_seconds` starts a refresh, and one that finds it older than twice that
waits for the refresh. Under traffic a change is seen within `poll_seconds`;
the bound is 2 × `poll_seconds` (10 s with the default). The end-to-end test
(`test/e2e/revocation-feed.e2e-spec.ts`) disables an account through the CLI
and measures how long the published reader goes on admitting its token.

| Setting (Admin → Settings → Tokens) | Default | |
|---|---|---|
| `REVOCATION_FEED_POLL` | `5s` (at most `10s`) | How often a reader asks. Travels in every answer; a product configures nothing. |
| `REVOCATION_FEED_FAIL_CLOSED_AFTER` | `60s` (at most `10m`) | See below. |
| `REVOCATION_FEED_REQUIRES_CLIENT` | off | See above. |

## When a reader cannot reach Auth

Stated, and the same in every reader:

- **An ordinary check fails open.** The token is admitted on the list as it
  was last read, and the reader reports it (one line on stderr a minute by
  default, or its `onStale` hook). An outage here does not sign everybody out
  of every product.
- **A sensitive check fails closed after a grace.** Where a wrong admission
  is operator power or money (an operator's session in a product, Billing),
  the reader admits for `fail_closed_after_seconds` without an answer and
  then refuses (`revocation_unavailable`) until the feed answers again. A
  process that has never read the list counts the grace from its first
  attempt.

- **An issuer that answers 404 has no feed** (an Auth older than this
  route, a development IdP). There is nothing to wait for: every check stays
  open and the reader reports it. Any other failure is an outage.

What was already on the list stays refused throughout.

## Where the list lives

In Redis, beside the browser-session cutoffs. Two things keep it true to the
database:

- a list found without its epoch (a new deployment, a lost Redis) is rebuilt
  from the accounts that are disabled and the clients that are suspended,
  under a new epoch, so every reader reads it in full;
- once a minute, an account disabled or a client suspended in the last day
  that the list does not hold is added, with a warning in the log: the state
  was written past the services that write the list. That covers the feed
  only; see "The only supported ways" in [ACCOUNT-STATE.md](ACCOUNT-STATE.md).

## Readers

- `@inite/auth-resource` (`packages/resource`): `createTokenVerifier` checks
  the feed by default; `revocation: { sensitive: true }` for money and
  operator services. `createRevocationReader` is the reader on its own.
- `@inite/auth` (inite-shared), the kit every product signs in with: the
  same file.
- A port in another language follows `packages/resource/src/revocation.vectors.json`.

## What this does not do

- **One session of several.** Access tokens carry no session id, so "sign
  out this device" ends that device's refresh token and its access token
  runs to `exp`. Refusing it earlier needs a session claim in the token,
  which is a change to the claim contract.
- **Credentials a product issued itself** (its own API keys, its own long
  sessions). A product ties those to the subject and asks the reader with
  the time it issued them as `iat`.
- Introspection (`POST /v1/oauth/introspect`) already answers
  `active: false` for all three states; a resource that introspects on every
  request needs nothing else.
