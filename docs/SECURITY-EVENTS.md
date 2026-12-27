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
   `security_event_write_failures_total{class,effect}`. No label is a client
   id, a user id or an address.

## Two ways an event is written

**Best-effort**, for what there is much of (sign-ins, tokens, refusals,
limits): recording never fails or delays the action it records. The line is
written first, the row is inserted without being awaited, and a failed insert
is counted as `security_event_write_failures_total{effect="lost"}`.

**With the change**, for a change to a privilege, an account's state, a
client or a setting made through `changeWithSecurityEvents`
(`src/security-events/must-write.ts`): the row is inserted in the same
database transaction as the change. If the insert fails the transaction is
rolled back, so there is no such change without its row, and the caller is
answered `503` and may try again. The log line and the counter follow the
commit. Written this way today: a setting set or reset, an account disabled
(by an operator or by an alert rule) or enabled, an operator's edit, role change, deletion or emergency sign-out of
an account, a client suspended or resumed, a partner role granted or taken by
a service, and the wipe of credentials on the first proof of an address.

When the table cannot take rows, those actions are refused until it can. An
operator sees it three ways: the admin call answers `503` with "The change
was not made: its security event could not be recorded", the log has an
error line `change not made, its security event could not be stored [<event>]`
with the database's message, and
`security_event_write_failures_total{class="change",effect="change_rolled_back"}`
rises. `effect="lost"` with `class="change"` is a change that was made by a
path not yet written this way and whose row is missing; with
`class="volume"` only the log line of a sign-in or token event exists.

## The catalogue

`src/security-events/catalogue.ts` is a TypeScript union: an unknown name, or
an event without the fields its entry requires, does not compile.

| Event | Outcome | Says |
|---|---|---|
| `signin.succeeded`, `signin.refused` | success / refused | the door (`password`, `password-reset`, `email-code`, `magic-link`, `passkey`, `wallet`, `telegram`, `federation`, `saml`), the account when known, a reason code on refusal |
| `account.created` | success | the door, the account, whether a contact was proven |
| `signup.refused` | refused | no account for this address and none takes it: the door (a sign-up door, `email-change` or `password-reset`), a reason code (`email_domain_refused`, `mail_domain_unreachable`, `verified_domain_limit`, `verified_mx_limit`), the domain of the address in `details.emailDomain`, and for a limit the limit and the mail host |
| `passkey.added`, `passkey.removed`, `passkey.refused` | success / refused | door `passkey`, the account, the passkey's row id as the target; on a refused registration the reason (`proof_failed`, `challenge_expired`, `conflict`). A refused passkey sign-in is `signin.refused` with door `passkey` and the reason (`unknown_credential`, `proof_failed`, `counter_regressed`, `challenge_expired`) |
| `account.disabled`, `account.enabled` | success | the account, the operator, `details.from` and `details.to` (`active`, `disabled`). Written with the change |
| `token.issued`, `token.refreshed`, `token.revoked`, `token.refused` | success / refused | the grant, the client, the reason on refusal. A refused `authorization_code`, `refresh_token` or `device_code` grant is one `token.refused` with `details.grant`, the client that authenticated and, once the server knew whose grant it was, the account. The reason is what the server knows, finer than the answer: `invalid_grant` (a code, refresh token or device code nobody issued), `invalid_request`, `code_replay` (with `details.familyRevoked` and `details.accessTokensEnded`: whether the revocation feed was written), `code_expired`, `pkce_mismatch`, `redirect_mismatch`, `client_mismatch`, `token_expired`, `refresh_rotated`, `invalid_target`, `expired_token`, `access_denied` (a device the person refused), `account_disabled`, `email_unverified`, `email_missing`, `demo_account`. `invalid_grant` and `invalid_request` are what anybody can send: per network 120 a minute are written, every one is counted. A device that is told `authorization_pending` or `slow_down` was not refused and writes nothing |
| `token.introspected` | success | RFC 7662: the caller (`actorClientId`), the client the token was issued to (`clientId`), its audience; in `details` the answer (`result`), why (`verdict`), the kind of token (`issuedKind`), whether the token names the caller (`audienceMatch`, `clientMatch`) and the caller rule's `mode` |
| `token.scopes_withheld.no_organisation` | refused | the account, the client, the scopes left out |
| `consent.granted`, `consent.refused`, `consent.revoked` | success / refused | the account, the client, the scopes |
| `client.registered` | success | the client, and whether it registered itself (`dcr`), an operator created it (`admin`), or it named itself by URL and a person approved it (`metadata_document`) |
| `client.metadata.refused` | refused | a `client_id` URL whose metadata document was not accepted: the reason (`host_not_allowed`, `host_denied`, `documents_disabled`, `document_unreachable`, `document_unavailable`, `document_invalid`, `name_reserved`, `rate_limited`, `daily_cap`) and `details.host`, the host of the URL. `document_unavailable` is the one reason that is not a verdict on the document: its host did not answer in time, the connection failed, or it answered 5xx, and the caller was answered 503 `temporarily_unavailable`. Never the path or the query, and no `clientId`: the URL is the caller's own text |
| `client.metadata.stale_served` | success | the metadata document of a `client_id` URL could not be reached (`document_unavailable`) and the one this server accepted last was used past its cache lifetime, which it may be for 24 hours. `details.host` is the host of the URL, `details.pastSeconds` how far past the lifetime. Written at most once every ten minutes per client while it lasts |
| `client.auth_method.downgrade_refused` | refused | a client that authenticates with its key published a metadata document that no longer declares `private_key_jwt`; the document was refused and the client left as it was. `details.host` is the host of the `client_id` URL, `details.from` the stored method, `details.to` the one the document declared. A change event, never sampled; written once an hour per client while the document stays that way |
| `admin.action` | success / failure | an operator action with no event of its own: `details.action` names it (`admin.user.updated`, `admin.machine_operator`, `admin.signup.disposable_list.refresh`, the federation, SAML, SCIM and SSF configuration actions), with its target |
| `setting.changed` | success | a runtime setting set or reset: the key as the target, the operator, `details.action` (`set`, `reset`), and the effective value before and after in `details.old` and `details.new`. A setting that holds a secret has neither: `details.value` is `changed` |
| `client.updated` | success / failure | an operator's edit of a client: `details.changedFields`, and for the security-relevant fields (redirects, scopes, grants, audiences, `active`, tenant, the first-party and operator marks, the authentication method) `details.old` and `details.new` as `field=value`. Deactivating a client is this event with `active=false` |
| `client.suspended`, `client.resumed` | success | the kill switch: the operator, the reason, and what was revoked (refresh tokens, codes, agents, people affected) |
| `client.secret_rotated`, `client.deleted` | success / failure | the client, the operator |
| `client.reaped` | success | the sweep removed self-registered clients nobody used: `details.count` |
| `api_key.created`, `api_key.revoked` | success / failure | the operator, the key's id as the target. Never the key. A key issued for a person is also revoked, for good, when that person's membership of the key's organisation ends (`organizations/membership-end.ts`): `details.cause` is `member_removed`, `member_deactivated` or `account_disabled`, the actor is whoever ended it (the operator, the product or the person it acted for, the tenant's directory as `machine`, `system` for a suspension the server made), the subject is the key's person and `orgId` the organisation |
| `privilege.platform_role_changed` | success | the platform roles of an account were set: the account, the operator, `details.old`, `details.new`. Written with the change |
| `privilege.service_role_changed` | success | a service granted or took a role at its own door (partner roles): the account, the calling client, `details.old`, `details.new`. Written with the change |
| `membership.added`, `membership.removed`, `membership.role_changed` | success / failure | membership of an application organisation, written by the product that owns it: the client, the organisation as the target, the role. `membership.role_changed` is the product's "add or set the role" call |
| `org.owner_transferred` | success / failure | the organisation, the new owner |
| `account.deleted` | success | the account, `details.cause` (`operator`, `unverified_expired`) |
| `account.locked` | refused | too many wrong passwords: the account, `details.failedCount`, `details.lockoutUntil` |
| `token.refresh.reuse_detected` | refused | a rotated refresh token was presented again and its family was revoked: the client, the account |
| `session.revoked` | success | sessions of an account were ended: `details.scope` (`one`, `all`), and `details.cause: operator` for an operator's emergency sign-out |
| `policy.refused` | refused | a 403: the route as declared, who was refused, a reason code |
| `rate_limit.hit` | refused | a 429: the route, or the name of a limit counted per account (`email-change:daily`). The actor is the signed-in account when the browser's session names one |
| `challenge.failed` | refused | a hosted-form door was asked without a solved Turnstile token: the route, the form's action in `details.challengeAction`, the verifier's codes (`missing-input-response`, `invalid-input-response`, `timeout-or-duplicate`, `hostname-mismatch`, `action-mismatch`). Never the token |
| `challenge.unavailable` | failure | the token could not be verified (the verifier did not answer, answered with an error, or the replay store was away): the route, a reason code, and `details.letThrough` — whether `TURNSTILE_FAIL_OPEN` let the request on |
| `security.alert` | failure | a count over these events passed a threshold (see Alerts): the rule, the count, the threshold and the window in `details`, and what it is about: an account, or a mailbox as its keyed hash and domain. Written by the server itself (`actorKind` `system`), with no address |
| `account.suspended` | success | the server disabled an account an alert was about, because nobody had proven a contact for it (see Automatic suspension): the rule, the count, the threshold and the window in `details`. Written by the server itself (`actorKind` `system`), with no address. The `account.disabled` event of the same moment is the disable itself |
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

## Bursts

Five reads for the moment attempts arrive in a wave, platform operators only
(`src/admin/security-bursts-admin.controller.ts`, queries in
`src/security-events/security-bursts.store.ts`). Each counts over a window
that ends now.

| Route under `/v1/admin/security-events/bursts` | Answers |
|---|---|
| `GET /sources?by=network\|address` | networks (/24, /64) or single addresses by the attempts from them that were refused, with how many mailboxes and accounts each tried |
| `GET /mailboxes` | mailboxes and wallets (keyed hash, domain, the account if one has it) by the distinct addresses that tried them, let through or not |
| `GET /new-accounts` | accounts created lately (`age`, default `7d`, at most `30d`) by the distinct addresses they signed in from |
| `GET /accounts` | existing accounts by the attempts on them that were refused, with the doors and reason codes |
| `GET /breakdown` | every refusal and failure by event, door and reason, and the sign-ups of the window (addresses, networks, accounts created) |

Common query: `window` (a duration from `1m` to `7d`, default `1h`), `limit`
(1 to 100, default 20), `min` (leave out rows under this count). Anything
else is a 400.

"Addresses" are distinct client addresses, an IPv6 address counted as its
/64. No answer holds an e-mail address: a mailbox is the keyed hash and the
domain the events already carry.

Every query is bounded by `ts` and names its events, so it reads
`security_events_event_ts_idx` over the window and nothing else. No index was
added for them.

The admin panel shows them under Admin → Security Events.

## Alerts

`src/security-events/security-alerts.evaluator.ts` asks the same questions
once a minute with thresholds from Admin → Settings → Security alerts. For
each answer over its threshold it writes one `security.alert` event, one
`WARN` line in the log, and counts `security_alerts_total{rule}` on
`/metrics`. It sends nothing anywhere: whatever watches the log stream, the
table or the metric is the notification.

| Setting | Default | Rule (`details.rule`) | Counts | Window |
|---|---|---|---|---|
| `ALERT_SIGNUP_BURST_ADDRESSES` | `30` | `signup_burst` | distinct addresses of accounts created and sign-ups refused, every method together | 10 minutes |
| `ALERT_SAME_MAILBOX_ADDRESSES` | `5` | `same_mailbox_many_addresses` | distinct addresses that tried one mailbox or wallet | 1 hour |
| `ALERT_NEW_ACCOUNT_MANY_ADDRESSES` | `5` | `new_account_many_addresses` | distinct addresses an account created in the last 7 days signed in from | 24 hours |
| `ALERT_EXISTING_ACCOUNT_REFUSALS` | `20` | `existing_account_refusals` | refused attempts on one existing account | 1 hour |
| `ALERT_ACCOUNT_RATE_LIMIT_REFUSALS` | `10` | `account_rate_limit_refusals` | times a limit refused a request one signed-in account made itself, on changing its e-mail address or asking for its verification mail again | `ALERT_ACCOUNT_RATE_LIMIT_WINDOW_MINUTES` (`60`; 1 to 1440) |
| `ALERT_ACCOUNT_ADMIN_REFUSALS` | `5` | `account_admin_route_refusals` | times a signed-in account that is no operator and no admin of a tenant was refused on the admin routes (`policy.refused` under `/v1/admin/`), the admin page's own probe (`GET /v1/admin/stats`) left out. One refusal on a route that changes a privilege (roles, a user, a setting, a client or its secret, an API key, a member or role of an organisation) is enough whatever the count | `ALERT_ACCOUNT_ADMIN_REFUSALS_WINDOW_MINUTES` (`15`; 1 to 1440) |

- `0` turns a rule off. A value that is not a whole number is not obeyed:
  the default applies.
- One replica evaluates a pass (a lock in Redis).
- One alert per wave: after an alert, its subject (the platform, a mailbox,
  an account) is not alerted on again for an hour, or a day for the 24-hour
  rule, however long the wave goes on. The mark is in Redis, so it holds
  across replicas and deploys.
- Without Redis nothing is evaluated: an alert that cannot be remembered
  would be written again by every pass.
- At most 20 subjects per rule are alerted on in one pass.
- An alert is kept as long as change events are (`SECURITY_EVENTS_RETENTION`).

### Automatic suspension

Three rules count only what an account did itself, signed in:
`new_account_many_addresses`, `account_rate_limit_refusals` and
`account_admin_route_refusals`. For those the
evaluator also hands the account to
`src/security-events/account-auto-suspension.ts`, which disables it by the
path an operator's "disable" takes (`AccountStateService.disable`: sessions,
refresh tokens, agents and mailed links end with it; `disabledReason` is
`auto:<rule>`) and writes `account.suspended`. Both events, `account.disabled`
(`actorKind` `system`, `details.cause` `auto_suspend`) and `account.suspended`,
are inserted in the transaction of the disable: an account is not suspended
without its record, and a pass that could not write it tries again. An
operator gives the account back with the existing enable action.

An account is suspended only when all of this holds:

- `ALERT_AUTO_SUSPEND_ENABLED` is on (default `true`);
- nobody has proven a contact for it: its e-mail address is not verified, it
  has no Telegram or SAML sign-in, and no organisation has it as a member;
- it is not an operator, a tenant admin or a demo persona (`users.metadata`);
- it was created at most `ALERT_AUTO_SUSPEND_MAX_ACCOUNT_AGE_DAYS` ago
  (default `7`);
- it is not disabled already, and was not suspended here in the last 24
  hours (an account an operator enabled again is not suspended a second time
  by the counts that suspended it);
- fewer than `ALERT_AUTO_SUSPEND_MAX_PER_HOUR` accounts (default `20`) were
  suspended in the last hour, all rules together. Past that the alerts are
  still raised, one `security.alert` with the rule `auto_suspend_cap` says
  so, and nothing more is suspended until the hour is over.

Otherwise the alert is all there is, and its `details.suspension` says why:
`proven_contact`, `privileged`, `too_old`, `already_disabled`,
`recently_suspended`, `cap_reached`, `switched_off`, `no_account` or `failed`.
A verified account is never suspended by a count: a person who travels or
changes network keeps their account. The rules about what anybody can do to
an account (`same_mailbox_many_addresses`, `existing_account_refusals`) never
suspend: they would let a stranger close somebody's account.

`account_admin_route_refusals` is the exception to the second and fourth
condition: it suspends an account whose address is verified, of any age,
because no page of this server sends those requests for an account that is
not an admin, and only the bearer of the account's own first-party token
reaches the guards that refuse them. An operator, an admin of a tenant
(`users.metadata`: `isAdmin`, `isSuperadmin`, the `admin` or `superadmin`
role) and a demo persona are neither suspended nor alerted on by it: an
admin's console asks for lists it may not read as a matter of course. A role
in an organisation is not such a tier: no admin route admits it, and every
account owns its personal organisation.

The suspension is asked on every pass, not once per wave: an account left
alone while the switch was off or the ceiling reached is taken when that is
over.

