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
e-mail change). Access tokens already issued run out on their own lifetime.
Both actions are written to the audit log (`admin.user.disabled`,
`admin.user.enabled`).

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

A connection belongs to one tenant. It signs in and links only active
members of that tenant's organisation, never an account with an admin scope,
and an address it names for the first time opens an account that is a member
of the organisation with its e-mail not marked verified. Creating and
deleting a connection is for platform operators.
