# Security events

One typed catalogue of security events, one emitter, three places every
event goes. Code: `src/security-events/`.

## Where an event goes

1. **A JSON line on stdout**, one per event, marked `"stream":"security_event"`
   so a log shipper can select the stream.
2. **A row in `security_events`** (migration `0042_security_events`). A deploy
   that recreates the container removes the container's log; the table stays.
3. **Counters on `/metrics`** (the scrape endpoint, which answers the
   monitoring network only): `security_events_total{event,outcome}`,
   `auth_signin_total{method,outcome,reason}` and
   `security_event_write_failures_total`. No label is a client id, a user id
   or an address.

Recording never fails or delays the action it records: the line is written
first, the row is inserted without being awaited, and a failed insert is
counted in `security_event_write_failures_total`.

## The catalogue

`src/security-events/catalogue.ts` is a TypeScript union: an unknown name, or
an event without the fields its entry requires, does not compile.

| Event | Outcome | Says |
|---|---|---|
| `signin.succeeded`, `signin.refused` | success / refused | the door (`password`, `password-reset`, `email-code`, `magic-link`, `passkey`, `wallet`, `telegram`, `federation`, `saml`), the account when known, a reason code on refusal |
| `account.created` | success | the door, the account, whether a contact was proven |
| `signup.refused` | refused | no account for this address and none takes it: the door (a sign-up door, `email-change` or `password-reset`), a reason code (`email_domain_refused`, `mail_domain_unreachable`, `verified_domain_limit`, `verified_mx_limit`), the domain of the address in `details.emailDomain`, and for a limit the limit and the mail host |
| `passkey.added`, `passkey.removed`, `passkey.refused` | success / refused | door `passkey`, the account, the passkey's row id as the target; on a refused registration a reason code (`passkey_registration_failed`, `passkey_challenge_expired`, `passkey_already_registered`). A refused passkey sign-in is `signin.refused` with door `passkey` and a reason code (`passkey_unknown`, `passkey_verification_failed`, `passkey_counter_regressed`, `passkey_challenge_expired`) |
| `account.disabled`, `account.enabled` | success | the account, the operator |
| `token.issued`, `token.refreshed`, `token.revoked`, `token.refused` | success / refused | the grant, the client, the reason on refusal |
| `token.scopes_withheld.no_organisation` | refused | the account, the client, the scopes left out |
| `consent.granted`, `consent.refused`, `consent.revoked` | success / refused | the account, the client, the scopes |
| `client.registered` | success | the client, and whether it registered itself (`dcr`) or an operator created it (`admin`) |
| `admin.action` | success / failure | the audited operator action, its target |
| `policy.refused` | refused | a 403: the route as declared, who was refused, a reason code |
| `rate_limit.hit` | refused | a 429: the route |
| `challenge.failed` | refused | a hosted-form door was asked without a solved Turnstile token: the route, the form's action in `details.challengeAction`, the verifier's codes (`missing-input-response`, `invalid-input-response`, `timeout-or-duplicate`, `hostname-mismatch`, `action-mismatch`). Never the token |
| `challenge.unavailable` | failure | the token could not be verified (the verifier did not answer, answered with an error, or the replay store was away): the route, a reason code, and `details.letThrough` — whether `TURNSTILE_FAIL_OPEN` let the request on |
| `audit.recorded` | success / failure | an audit-trail entry with no catalogue event of its own yet, under its audit name |

Every existing `OAuthAuditService.record` call is also emitted here under its
catalogue name (`src/security-events/audit-mapping.ts`); the `oauth_audit_log`
table and its API are unchanged.

`signup.refused`, `challenge.failed`, `challenge.unavailable`, `policy.refused` and `rate_limit.hit` are what a flood produces: per event and
network the first ten in a minute are written and stored, every one is counted.

## What is never in an event

A token, a code, a secret, a password, a session id, a cookie or an e-mail
address. A person is a user id. An address that was tried at sign-in is a
truncated SHA-256 and its domain. The user agent is a hash. `details` passes
a scrubber (`scrub.ts`) that drops keys naming a secret, replaces addresses
and redacts signed tokens, whatever the caller passed.

The client address is stored (`ip`, and its /24 or /64 as `ipNet`): it is the
address `src/common/client-ip.ts` resolved through the trusted proxies, never
a header read by the emitter.

## Retention

Two runtime settings (Admin → Settings → Security events), read at every
hourly pass:

| Setting | Default | Covers |
|---|---|---|
| `SECURITY_EVENTS_RETENTION` | `400d` | accounts, clients, consents, operator actions |
| `SECURITY_EVENTS_VOLUME_RETENTION` | `90d` | sign-ins, tokens, refusals, rate-limit hits |

A value that is not a duration, or is shorter than one day, is not obeyed:
the default applies.

## Reading the events

`GET /v1/admin/security-events`, platform operators only. Newest first, at
most 200 a page. Filters: `event`, `door`, `clientId`, `userId` (the account
concerned, the one that acted, or the one an agent acted for), `outcome`
(`success`, `failure`, `refused`), `since`, `until`, `page`, `limit`.
