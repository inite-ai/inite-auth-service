# Disabled accounts

An operator can disable an account. A disabled account is refused on every
sign-in method (password, e-mail code, sign-in link, passkey, federated
provider, SAML, wallet, Telegram) and on every token path (authorization
code, consent, device approval, refresh, token exchange, API-key
introspection, the first-party session token). The holder of the account
cannot lift the state: a password reset is neither mailed nor honoured.

```
POST /v1/admin/users/:userId/disable   { "reason": "…" }   (platform operator)
POST /v1/admin/users/:userId/enable    { "reason": "…" }
```

Disabling ends the account's browser sessions, refresh tokens, sign-in links
and agents at once and withdraws its mailed links (reset, verification,
e-mail change). Access tokens already issued are refused by the resource
servers within seconds, from the revocation feed ([REVOCATION.md](REVOCATION.md)),
and the relying parties are sent a security event (`account-disabled`).
Both actions are made in one transaction with their security event
(`account.disabled`, `account.enabled`; `src/security-events/must-write.ts`):
a change that cannot be recorded is not made. Each is also written to the
audit log (`admin.user.disabled`, `admin.user.enabled`).

## Resetting two-factor for a person

An account with two-factor on passes a second step at sign-in (SECURITY.md,
"Two-step sign-in"). A person who lost the authenticator app and the backup
codes cannot pass it, and a password reset does not remove it. A platform
operator removes it for them:

```
POST /v1/admin/users/:userId/two-factor/reset   { "reason": "…" }   (platform operator)
```

It removes the authenticator secret and the backup codes, ends the
account's browser sessions and refresh tokens, and clears the wrong-code
count. The person then signs in with their first factor alone and sets
two-factor up again from the account page. The change is made in one
transaction with its security event (`credential.changed`, kind `totp`,
`details.action: reset_by_operator`, the operator as actor, the account as
subject) and is written to the audit log (`admin.user.two_factor_reset`).
Confirm who is asking before using it: after the reset the first factor
alone opens the account.

## The only supported ways

The admin API above, or the same service from inside the container for an
operator with no browser session:

```
node dist/cli/scripts/account.js show    --id <uuid>
node dist/cli/scripts/account.js disable --id <uuid> --reason "<why>" [--apply]
node dist/cli/scripts/account.js enable  --id <uuid> --reason "<why>" [--apply]
node dist/cli/scripts/account.js signal  --id <uuid> [--apply]
```

Without `--apply` it prints what it would do and writes nothing. It is the
same code path, so it is recorded the same way: the security event and the
audit row name the actor `cli:scripts/account`.

**Do not disable an account by editing its row.** Setting `disabledAt` in SQL
stops new sign-ins and new tokens and nothing else: the refresh tokens stay
live in the table, the agents stay unrevoked, the browser sessions are not
cut, no security event is sent and nothing is audited. The revocation feed
picks the row up within a minute and logs a warning, so the account's access
tokens do stop at the resource servers; everything else waits for

```
node dist/cli/scripts/account.js signal --id <uuid> --apply
```

which does everything `disable` does after the state is written, for an
account that is already disabled. It is also how to send the security event
again to a receiver that missed it.

## What counts as disabled

| Marker | Set by |
|---|---|
| `users.disabledAt` is not null | the endpoints above |
| `users.passwordHash` starts with `!banned-` | written by hand before the column existed; migration `0037_account_state` copies it into `disabledAt` |
| `users.lockoutUntil` in the future that the wrong-password backoff did not set | `POST /v1/admin/users/:userId/revoke-sessions`, or by hand |

The wrong-password backoff (five or more misses, at most 24 hours) is **not**
this state: it holds the password sign-in only, so typing wrong passwords for
somebody else's address cannot keep its owner out of a passkey or code
sign-in.

`enable` clears all three markers. An account that carried the `!banned-`
marker comes back without a password and sets one through a mailed reset.

## Browser sessions

Sessions are not indexed by account, so ending them is a moment in time: a
session authenticated before the account's cutoff is destroyed the next time
it is presented. The cutoff is also set when a password is reset and when an
e-mail change completes — both sign the account out everywhere.

## The first proof of an address

Anybody can register an address with a password before its owner ever shows
up. The first time the address is proven by whoever reads its mailbox — an
e-mail code, a sign-in link, a password reset, or a federated provider that
asserts it as verified — everything put on the account before that proof is
removed: the password, passkeys, wallets, linked identities, two-factor
setup, API keys, agents, refresh tokens and browser sessions. The event is
written to the audit log as `account.email_first_proof`.

An account's own "verify your e-mail" link does not trigger this: it is
mailed to the same address and completes the registration that asked for it.

## Sign-in links

`POST /v1/auth/email/verify { "token": "…" }` uses a link. The page the mail
opens asks for one click and makes that request; fetching the link uses
nothing. A link is stored as a hash, works once, and resumes an OAuth
authorization only in the browser that asked for it.

## SAML connections

A connection belongs to one tenant. It signs in only active members of that
tenant's organisation, never an account with an admin scope, and among the
members only:

- an account already bound to the connection (it signed in through it
  before); and
- an account the organisation opened itself: through this connection, or
  through its SCIM directory (`memberships.provisionedAt`). Such an account
  is bound on its first sign-in.

An account the assertion names only by its e-mail address is neither signed
in nor bound, member or not: an organisation can add anybody's account as a
member, and that is not the account owner's consent to be signed in by the
organisation's identity provider. The person lands on the login page with
`federation_error=saml_not_connected`; the security event's reason is
`identity_not_linked`. A membership written before the column existed counts
as not provisioned.

An address the connection names for the first time opens an account that is
a member of the organisation with its e-mail not marked verified.

Only SP-initiated sign-in is accepted. The id of every AuthnRequest is kept
in Redis for ten minutes, per connection, so any instance can receive the
answer; a response without `InResponseTo`, or naming a request this
connection did not send, is refused, and so is an assertion id seen before
(remembered until the assertion's `NotOnOrAfter`). The answer is honoured
only in the browser that started the request (a `__Host-` cookie set at
`/start`).

Creating and deleting a connection is for platform operators.
