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
