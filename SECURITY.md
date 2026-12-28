# Security model + known limitations

This service is the identity provider for the INITE ecosystem.
Anything that lands here — user sessions, OAuth tokens, machine-to-
machine credentials — is sensitive. The list below is the running
ledger of security-relevant features that ship today and the
properties we know we have NOT yet bought.

## What ships today

| Surface | Status |
|---|---|
| Helmet CSP / HSTS / X-Frame / Referrer-Policy | ✓ on `/` |
| RS256 JWT signing via JWKS (`auth-rs256-key-1`) | ✓ |
| HS256 fallback when `JWT_PRIVATE_KEY` unset | dev only |
| Refresh-token rotation + theft detection | ✓ (auto-revoke family; 30 s reuse grace for concurrent refreshes, below) |
| HMAC'd refresh-token lookup (O(1), no bcrypt scan) | ✓ |
| PKCE on authorization_code | ✓ (mandatory) |
| Per-route throttling | ✓ (counters in Redis: they survive a restart and hold across instances) |
| A sign-in method refusing many addresses holds callers it has not seen sign in | opt-in (`SIGNIN_MANY_ADDRESSES_ENABLED`; below) |
| Operator suspension of an OAuth client (kill switch) | ✓ (below) |
| Per-client throttling on `/oauth/token` | ✓ (token-throttler.guard) |
| Per-network limits on registration and password sign-in | ✓ (IPv4 /24, IPv6 /64; below) |
| Disposable e-mail domains refused at sign-up, on e-mail change and as a proven contact | ✓ (below) |
| Admin-level scopes issued per person, not per client | ✓ (below) |
| `client.active` enforced at validate-time | ✓ |
| Audience binding via `allowedAudiences` per client | ✓ |
| Durable audit log (`oauth_audit_log`) | ✓ |
| Typed security events: JSON log line, `security_events` table, `/metrics` counters | ✓ ([docs/SECURITY-EVENTS.md](docs/SECURITY-EVENTS.md)) |
| M2M JWT TTL ≤5min (revocation window) | ✓ (`JWT_M2M_ACCESS_TOKEN_EXPIRY`) |
| Constant-time client lookup (bcrypt-equalised) | ✓ |
| Token introspection (RFC 7662) | ✓ |
| AdminGuard + role-gated admin endpoints | ✓ |
| Webauthn / passkey primary auth | ✓ |
| Magic-link + password fallback | ✓ |
| 2FA TOTP | ✓ |
| GDPR delete cascade (user→sessions+tokens+passkeys+wallets) | ✓ |
| Audit-log export (CSV/JSON) + signed webhook sink | ✓ |

## Per-endpoint rate limits

Global default is 60 req/min/IP (`ThrottlerModule`). Sensitive endpoints
tighten this with an explicit `@Throttle` (per-IP unless noted):

| Endpoint | Limit |
|---|---|
| `GET /v1/oauth/authorize` | 20 / min |
| `POST /v1/oauth/token` | per-client (token-throttler.guard) + per-client_id guard |
| `POST /v1/oauth/par` | 60 / min |
| `POST /v1/oauth/device_authorization` | 30 / min |
| `POST /v1/oauth/device/request` | 20 / min |
| `POST /v1/oauth/device/approve` | 10 / min |
| `POST /v1/auth/otp/request` · `mfa/request` | 5 / min (+ email throttler guard) |
| `POST /v1/auth/otp/verify` · `mfa/verify` | 10 / min |
| `POST /v1/auth/second-step` | 10 / min (+ per-account count with growing holds) |
| `GET /v1/auth/oauth/:provider/{start,callback}` | 20 / min |
| `POST /v1/auth/password/reset-request` | login-email throttler guard |
| `GET /v1/auth/security/audit` | 20 / min |

Password login additionally enforces per-account lockout with exponential
backoff (1m → 5m → 15m → 1h → 24h) after 5 consecutive failures.

**Where the counters live.** Every limit above, and every throttler guard
(per address with IPv6 counted per /64, per account, per client and network),
keeps its count in Redis (`src/common/throttle/redis-throttler.storage.ts`),
keyed by the guard's SHA-256 of route and caller. A restart does not hand out
fresh budgets and several instances share one count. The address is always
the one `client-ip.ts` resolves from trusted hops, never a forwarded header
as the caller wrote it. A window is counted from its first request.

**One count per sign-in method.** Each method (password, e-mail code,
sign-in link, passkey, wallet, Telegram Mini App) also counts the distinct
addresses whose attempts it refused in a sliding window
(`src/common/throttle/sign-in-pressure.service.ts`). With
`SIGNIN_MANY_ADDRESSES_ENABLED` on (Admin → Settings → Sign-in protection;
off by default), a method past `SIGNIN_MANY_ADDRESSES_THRESHOLD` (default 50)
addresses in `SIGNIN_MANY_ADDRESSES_WINDOW` (default 10m) answers 429
(`signin_rate_limited`) with `Retry-After` to callers it has not seen sign in
before, until the count falls. A caller is known by an address, or by the
`__Host-inite.dev` cookie set while the mode is on, that completed a sign-in
in the last 30 days; known callers are not held. Off, the count is kept and
logged (`rate_limit.door_pressure`) and nobody is refused by it. Sign-in by a
provider redirect (federation, SAML, the Telegram widget) is not counted.

**When Redis does not answer** (`rate_limit.store_unavailable` in the log):

| What | Behaviour |
|---|---|
| `@Throttle` limits and throttler guards | counted in the process instead, per instance, as before Redis held them |
| Sign-in: per-network limit, distinct-accounts-per-address guard, many-addresses mode | fail open: the attempt goes on uncounted |
| Sign-up: per-network and overall quota | fail closed: no account is created, 503 `signup_unavailable` |

Browser sessions are in Redis too, so a sign-in that needs a session still
cannot complete while Redis is away; failing open only means the limits are
not what turns it away.

## Suspending a client

A platform operator can stop one OAuth client for everyone
(`POST /v1/admin/oauth-clients/suspend`, body `{ clientId, reason }`;
`/resume` lifts it). It applies to any client: registered by an operator,
self-registered (RFC 7591) or named by a metadata document.

- While suspended the client is refused wherever a client is named:
  `/authorize` and the consent endpoints answer `unauthorized_client`; the
  token endpoint (every grant, refresh included), PAR, introspection and
  revocation answer `invalid_client` (401).
- Suspending revokes the client's refresh tokens and its agents, and
  withdraws its unspent authorization codes. Resuming gives none of them
  back.
- Every person who had a session or an agent at the client is named to the
  relying parties: one CAEP `session-revoked` event per person on the Shared
  Signals streams that asked for it, with `reason: client_suspended` and the
  `client_id`. A receiver can end what it holds for that person through the
  client without waiting for an access token to run out.
- The suspension is written in one transaction with its security event: if
  the event cannot be stored, nothing is suspended and nobody is signalled
  (docs/SECURITY-EVENTS.md).
- Access tokens already issued are signed and cannot be recalled: at a
  resource server that verifies the signature only, they stay valid until
  they expire (minutes). Where this server answers for them they stop at
  once: introspection answers `active: false`; `/oauth/userinfo` answers
  401; this server's own routes no longer take the client's
  `resource=<issuer>` token as a sign-in; the machine doors (SCIM, partner
  roles, app and storefront organisations, the machine-operator admin
  routes) refuse the client's token; a self-registered agent's DID document
  says `deactivated`.
- The state is separate from `active` and only an operator writes it. A
  suspended metadata-document client is not fetched again and its row is not
  rewritten. A registration that repeats a suspended client's `software_id`,
  or its name and redirect URIs, is refused (`invalid_client_metadata`).
  Those marks are the registrant's own words: this stops software that
  registers again unchanged, not software that renames itself.
- A suspended client cannot be deleted (the row is what keeps it refused)
  and is not reaped. Resume first.
- The operator's DID and the reason are kept on the row and in the audit log
  (`client.suspended`, `client.resumed`). Resuming gives no token back.

## Sign-up protection

All of it is tuned at runtime in Admin → Settings → Sign-up protection; none
of it is an env var.

- **Disposable e-mail domains.** No new account is created on a
  disposable-mail domain, by password registration, the e-mail code or the
  sign-in link. The list is data this service owns, not a file in the
  repository: it is fetched by the service from the sources in
  `SIGNUP_DISPOSABLE_LIST_SOURCES`, kept in Postgres (`signup_domain_lists`,
  one row per source), held in memory as a set and shared by every instance.
  Subdomains match. A short list in the code
  (`src/common/signup/disposable-email-domains.ts`) applies as well.
  - *Source and licence.* The default source is the blocklist of the
    disposable-email-domains project,
    <https://github.com/disposable-email-domains/disposable-email-domains>,
    published under CC0 1.0 Universal, fetched from
    `https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf`.
  - *Outbound request.* By default the service contacts
    `raw.githubusercontent.com` and no other host for this: an https `GET`
    with a generic `User-Agent`, `Accept` and, after the first time,
    `If-None-Match`. No credentials, no cookie and nothing about this
    server's users or their addresses is sent. The request goes through
    `safeFetch` (`src/common/safe-fetch.ts`): https on port 443 only, a
    public address only, redirects not followed, the answer bounded to 8 MB
    and 20 s.
  - *Refresh.* Each source is asked every
    `SIGNUP_DISPOSABLE_LIST_REFRESH_HOURS` (default 24), by one instance at
    a time (a Redis lock); the others reload when the stored hash changes
    (checked every ten minutes). Admin → Settings → Sign-up protection shows
    the domain count, the sources, the last successful refresh and the last
    error, and has "Refresh now".
  - *A refresh that fails changes nothing.* An answer that is not one domain
    per line, is empty, is over the size cap, or is more than a fifth
    shorter than the list held is refused: the list held stays, the error is
    shown in the admin panel and recorded
    (`signup.disposable_list.refresh_failed`, as an `audit.recorded`
    security event). A source that failed is asked again within the hour.
  - *First start.* With an empty table the sources are fetched at once in
    the background; start-up does not wait for it. Until a list has arrived
    only `SIGNUP_BLOCKED_EMAIL_DOMAINS` and the short list in the code
    refuse an address, and the admin panel says "no list yet".
  `SIGNUP_DISPOSABLE_LIST_ENABLED` (default on) switches the fetched list
  and the fetching off, `SIGNUP_BLOCKED_EMAIL_DOMAINS` adds domains
  (default `mail.cx`), `SIGNUP_ALLOWED_EMAIL_DOMAINS` exempts them
  (exceptions win); these two are the only hand-edited parts. A refusal is
  a `signup.refused` security event with the door and the domain. Password registration answers a generic
  400; the code and link endpoints send nothing and keep their generic
  answer. Accounts that already exist keep signing in.
  The same rule, read through one helper (`isRefusedEmailDomain`), holds
  past sign-up:
  - an account that exists does not take such an address. An e-mail change
    (`POST /auth/identity/email/change`, the only way an account with no
    address, such as a wallet or Telegram one, gets one) answers the same
    generic 400 before anything is stored or mailed, and the link of a
    change requested earlier does not complete it;
  - a sign-in provider's verified address on such a domain creates no
    account;
  - such an address, verified or not, is not a proven contact: the account
    gets no personal workspace, and so no product scopes for want of an
    organisation (`PERSONAL_WORKSPACE_REQUIRES_VERIFIED_EMAIL`). This is
    read at each sign-in and refresh, so it also covers accounts created
    before a domain was listed, and an allow-list entry restores them.
  Accounts an operator or a tenant's identity provider vouches for (admin,
  SCIM, SAML) are not subject to it.
- **A domain that cannot receive mail.** A sign-up, or a change of address,
  to a domain with no MX and no address record is refused like a
  disposable one: the verification could never arrive. The lookup has a
  short timeout and a small cache, and a resolver that does not answer
  lets the sign-up through. `SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED` (default
  on) turns the lookup off.
- **Unverified sign-ups do not pile up on a domain, and do not close it.**
  A small domain keeps `SIGNUP_PENDING_PER_DOMAIN_LIMIT` (default 1)
  password sign-ups that nobody has verified. A further sign-up there is
  never refused for it: the older waiting account, if it has nothing on it
  and is not disabled, is removed and its link stops working.
- **New verified accounts per domain and per mail host.** The first proof of
  a new account's address (verification link, e-mail code, sign-in link,
  reset link) is counted over a rolling 24 hours per registrable e-mail
  domain (`SIGNUP_VERIFIED_PER_DOMAIN_DAILY_LIMIT`, default 5) and per mail
  host, the registrable part of the domain's lowest-preference MX
  (`SIGNUP_VERIFIED_PER_MX_DAILY_LIMIT`, default 5). It is counted at the
  proof, so only somebody who reads a mailbox at the domain can use it up.
  Over a limit the proof is answered 429 (`try_later`); the account, and
  the link or code, are kept and work once there is room. Not counted:
  shared mailbox providers (`SIGNUP_SHARED_MAIL_DOMAINS`), shared mail
  hosts (`SIGNUP_SHARED_MX_HOSTS`), an address with a pending organisation
  invitation, an account that is already a member of an organisation, and
  an address a sign-in provider vouches for. `0` turns a limit off. The
  registrable part is an approximation (last two labels, three under a
  country domain's generic second level), not the Public Suffix List.
- **Per-network limits.** On top of the per-address and per-account limits,
  one network (IPv4 /24, IPv6 /64) may create `SIGNUP_SUBNET_LIMIT` accounts
  per `SIGNUP_SUBNET_WINDOW` (default 10 per 1h, counted when the account is
  created, every self-service door together: password, e-mail code, sign-in
  link, wallet, Telegram, sign-in provider) and make `LOGIN_SUBNET_LIMIT`
  password sign-in attempts per `LOGIN_SUBNET_WINDOW` (default 100 per 10m).
  `0` turns a limit off. A block is a 429 and an
  `auth.flood.subnet_blocked.<signup|login>` audit row.
- **One ceiling for everyone.** `SIGNUP_GLOBAL_HOURLY_LIMIT` (default 60,
  `0` = off) is how many accounts those doors may create in one hour
  together, whatever network each request comes from. Past it a new account
  is answered 429 (`signup_rate_limited`) with an
  `auth.flood.signup_ceiling` audit row; existing accounts sign in as
  before. Accounts a tenant vouches for (SCIM, SAML) are not counted.
- **Doors that create an account from a sign-in.** A wallet, a Telegram user
  or a provider identity nobody has linked gets a new account on first
  sign-in. Each door has a switch, on by default: `WALLET_SIGNUP_ENABLED`,
  `TELEGRAM_SIGNUP_ENABLED`, `FEDERATION_SIGNUP_ENABLED`. Off, the unknown
  caller gets a 403 (`signup_disabled`) and nothing is written; an account
  that exists signs in as before.
- **An account without an e-mail address is held until it adds one.** A
  first sign-in by wallet, or through a provider that vouches for no
  address, creates an account nobody can be reached at. With
  `SIGNUP_REQUIRE_EMAIL_FOR_TOKENS` on (the default) such an account is a
  sign-in at this server only, like a password account with an unverified
  address: no authorization code, consent, device approval or token pair,
  and a refresh token it holds buys nothing, until it adds an address and
  verifies it. The refusal is `access_denied` (403 at `/authorize` and the
  consent and device screens, 400 at the token endpoint), recorded as a
  `token.refused` security event with the reason `email_missing`.
  - *Who is not held.* An account created before
    `SIGNUP_REQUIRE_EMAIL_SINCE`: the server writes that moment the first time
    it runs with the rule on, so turning the rule on takes nothing from an
    account that exists; an operator moves the line by editing the setting.
    An account an organisation's own SAML connection signs in. And an
    account with a Telegram identity: that identity is written only for a
    Telegram user whose Mini App `initData` or Login Widget answer verified
    against the token of a bot bound to the client, so the account has a
    contact somebody proved. A Telegram Mini App has no screen of this
    server's where an address could be asked for; its new accounts are
    issued codes and tokens as before, and how many may be created is
    capped by `SIGNUP_NO_EMAIL_HOURLY_LIMIT` with the other accounts
    without an address. A payload that does not verify creates nothing and
    signs nobody in.
  - *Adding the address.* The hosted pages send such an account to
    `/attach-email` before the consent screen. The address typed answers to
    the rules of a password sign-up: the disposable-mail list and blocked
    domains, the mail-host lookup, the room for unconfirmed requests per
    domain (`SIGNUP_PENDING_PER_DOMAIN_LIMIT`: an older request's link stops
    working, the account stays), the budget for mail to unproven addresses,
    and, when the link is followed, the per-domain and per-mail-host share of
    new verified accounts. The answer is the same whether or not another
    account has the address; nothing is merged, and a verified owner is told
    by mail, as at sign-up. The link completes only in a browser signed in to
    the account that asked, so the person at the mailbox and the holder of
    the account are the same person.
  - *A ceiling of their own.* `SIGNUP_NO_EMAIL_HOURLY_LIMIT` (default 5, `0` =
    off) is how many such accounts everyone together may create in one hour,
    on top of the two limits above; past it the sign-in is a 429
    (`signup_rate_limited`) with an `auth.flood.signup_ceiling.no_email`
    audit row.
  - *Cleaning up.* The hourly run that removes unverified e-mail accounts
    (`UNVERIFIED_ACCOUNT_PRUNE_ENABLED`, off by default, same TTL) also
    counts, and when on removes, held accounts that never added an address
    and have nothing on them but the wallet or sign-in they were created by.
    It logs `account.unattached.prune`.
- **One log line per account.** Every creation logs
  `account.created {"door","userId","clientId","contactProven"}`: which door
  (`password`, `email-code`, `magic-link`, `wallet`, `telegram`,
  `federation`, `saml`, `scim`), for which client if known, and whether the
  account starts with a proven or vouched-for contact. No address is in it.

### A challenge on the hosted forms (Cloudflare Turnstile)

Off by default, and off until both keys are set. All of it is runtime
settings in Admin → Settings → Sign-up protection; the sign-in pages read
what applies from `GET /v1/auth/challenge`, not from a build variable.

| Setting | Default | |
|---|---|---|
| `TURNSTILE_ENABLED` | off | the switch |
| `TURNSTILE_SITE_KEY` | unset | public; the browser reads it |
| `TURNSTILE_SECRET_KEY` | unset | a secret setting: stored like the others, never shown by the admin API or panel |
| `TURNSTILE_MODE` | `signup` | `signup`: password sign-up, the sign-in link, the e-mail code, adding an address to an account that has none, and a wallet or Telegram-widget sign-in that creates an account (a Telegram Mini App is not asked). `all`: also password sign-in and the password-reset request |
| `TURNSTILE_FAIL_OPEN` | off | off: a verifier that cannot be reached is a retryable 503. On: the request is let through and recorded |
| `TURNSTILE_VERIFY_URL` | Cloudflare's `siteverify` | for a deployment that reaches Cloudflare through its own proxy |

- **What the server checks.** The token travels in the `X-Turnstile-Token`
  header. One guard (`src/common/challenge/`) verifies it with Cloudflare's
  `siteverify` under a 4 s timeout: it must be solved, for the hostname of
  `FRONTEND_URL`, for the action of the door it is sent to, and not seen
  before (a 10-minute mark in Redis, besides Cloudflare's own single use).
  A refusal is a 403 `challenge_failed`; nothing is created and nothing is
  mailed.
- **Wallet and the Telegram widget: asked only when an account is created.**
  A wallet or Telegram user who already has an account is never asked. A
  Telegram Mini App (`POST /v1/auth/telegram/webapp`) is never asked either:
  it is the product's page inside Telegram and cannot show the widget of the
  sign-in pages; what it brings is `initData` signed for the client's bot,
  and an account it creates counts against `SIGNUP_NO_EMAIL_HOURLY_LIMIT`,
  `SIGNUP_GLOBAL_HOURLY_LIMIT` and the per-network limit. The server
  cannot know which it is before the signature (or Telegram's signed answer)
  is verified, so the hosted page shows the widget for these doors whenever
  the challenge is on and always sends the token; the server looks at it only
  after the proof is verified and nobody is linked. A caller that cannot
  prove control of the wallet or Telegram account is answered the same
  either way; whether an account exists shows only to the one who proved it
  is theirs. The Telegram widget's redirect carries no header: the token is
  verified when the page asks for the widget (`/v1/auth/telegram/start`) and
  remembered with the one-use state; a first sign-in without it returns to
  the page to solve it.
- **What OAuth clients see.** Nothing: the OAuth endpoints (`/oauth/token`,
  `/oauth/authorize`, `/oauth/register`, the device flow), the proof of a
  mailed link or code, and everything a signed-in person does. A client's
  token flow does not change. The challenge is for the hosted e-mail and
  password forms only.
- **What stops working when it is on.** A caller of a covered door that
  cannot show the widget on the sign-in pages' own hostname: a script, or
  the SDK's `registerWithPassword` and `sendMagicLink` called from another
  site (and `loginWithPassword` in `all` mode). Those callers are meant to
  use the hosted pages through OAuth. Likewise a first sign-in that would
  create an account by `POST /v1/auth/wallet/siwe/verify` from another site
  or a script: it cannot carry a token solved on the sign-in pages. Sign-ins
  of wallets already linked are not affected, and neither is a Telegram Mini
  App.
- **Content-Security-Policy.** `https://challenges.cloudflare.com` is in
  `script-src` and `frame-src` statically (`frontend/next.config.js`): the
  header is fixed at build time and the switch is not. With the switch off
  no page requests anything from that origin.
- **Cloudflare's testing keys** pass every visitor. They are for a local
  check, not for a deployment.
- **Recorded.** `challenge.failed` and `challenge.unavailable` security
  events (sampled under a flood) and the counter
  `auth_challenge_verifications_total{action,result}`.

## Mail to addresses nobody has proven

Anybody can type an address that is not theirs into a sign-up, a sign-in
link or a code request; the person behind it then gets mail they did not ask
for. An address is *proven* once somebody who reads its mailbox has completed
a link or a code for an account with that address. Until then:

- **One mail, none of it written by the caller.** A password sign-up sends
  the verification mail and nothing else; the welcome mail follows the proof.
  No mail to an unproven address prints a name, and an e-mail change mail to
  the new address does not print the account's current one. No template
  prints a value unescaped. A name is printed (to a proven address only)
  when it does not read as markup or a link; `name` at sign-up is at most 80
  characters of letters, digits, spaces and `. , ' ( ) _ + -`.
- **A budget for every door together** (`src/common/mail-budget`). Counted
  per mail, when it is about to be sent, across password sign-up, resend of
  the verification mail, sign-in link, e-mail code, e-mail change, password
  reset for an account that never proved its address, and the security
  notices to such an account: `MAIL_UNPROVEN_HOURLY_LIMIT` (default 30),
  `MAIL_UNPROVEN_DAILY_LIMIT` (200) and
  `MAIL_UNPROVEN_PER_DOMAIN_HOURLY_LIMIT` (10; a large mailbox provider is
  one domain like any other). 0 turns a limit off.
- **Per mailbox**, across doors: `MAIL_PER_RECIPIENT_COOLDOWN_SECONDS`
  (default 60) between two mails and `MAIL_PER_RECIPIENT_DAILY_LIMIT`
  (default 5) in 24 hours. Counted on a canonical form of the address (lower
  case, no `+tag`, for Gmail no dots and one domain), which is used for
  counting only: mail is stored and delivered as typed, and the counters
  hold a hash.
- **A refusal is silent.** The door answers exactly as it does on success,
  makes no link or code (so one already in the mailbox keeps working) and
  sends nothing. The log has `mail.unproven.budget_exhausted` or
  `mail.unproven.recipient_limited` with the door and the recipient domain,
  never the address. If the counters cannot be reached, the mail is not sent.
- **Not counted:** mail to an address a verified account has.

All five are runtime settings (Admin → Settings → Sign-up protection). The
budget bounds how many strangers can be mailed; it can also be spent by
somebody to delay real sign-ups by e-mail for the rest of the hour. Sign-in
of verified accounts, and sign-up through a provider, a passkey or a wallet,
do not depend on it.
## Two-step sign-in (TOTP)

An account that turned two-factor on (an authenticator app, RFC 6238) passes
a second step at every sign-in that is one factor: password, sign-in link,
e-mailed code, a password reset that ends in a session, wallet, Telegram, a
social or OIDC provider, SAML, and a passkey that did not verify its holder.
A passkey that did (`fido` + `mfa`) is two factors already and is not asked.

After the first factor nothing says the browser is signed in. No session is
bound to the account, and the door hands out no token and no authorization
code. The server keeps a pending step in that browser's session (regenerated
at that moment): the account, the first factor and its door, where the
sign-in goes on, good for five minutes. A JSON door answers
`{ "mfa_required": true }`; a redirect door sends the browser to
`/login/second-step`. `POST /v1/auth/second-step { code }` takes a code of
the app or a backup code, binds the session (regenerated again, so the step
is used once) with `amr` = the first factor's values plus `totp` or
`backup-code`, plus `mfa`, and answers what the door would have answered.
The account is read again at that moment: one disabled meanwhile is refused.
A Telegram Mini App has no page of this server, so there such an account
gets 403 `second_factor_required` and signs in through `/authorize`.

Every door goes through one function, `completeFirstFactor`
(`src/auth/session/first-factor.ts`); a server whose gate is not connected
completes no sign-in.

The code is checked in one place (`src/identity/second-factor.service.ts`),
at sign-in, for a confirmation inside a session
(`POST /v1/auth/identity/2fa/verify`, which raises the session's `amr`), and
when two-factor is turned on or off on the account page, so the code that
turns it on does not also complete a sign-in:

- An authenticator code is accepted once. The time step it belongs to is
  remembered per account; a code of that step or an earlier one is refused.
- A backup code is removed by one conditional UPDATE, so of two requests
  carrying it one is let through.
- Wrong codes are counted per account, wherever they come from and across
  sign-in attempts. From the fifth in a row, each further one is followed by
  a hold of 1 min, 5 min, 15 min, 1 h, then 24 h (429 with `retry_after`),
  and requests arriving together cannot each have a code looked at. Only a
  right code ends the count. The route's own per-address limit is on top.

A person who lost both the app and the backup codes is helped by an operator
(`POST /v1/admin/users/:userId/two-factor/reset`, docs/ACCOUNT-STATE.md).

Events: `signin.challenge_issued` with door `totp` when the step is opened
(the first factor alone is not a `signin.succeeded`), `signin.succeeded` with
the first factor's door and the full `amr` when it is completed,
`signin.refused` with a reason when it is not, `account.locked` with
`details.factor: second` when a hold starts.

## Changes to credentials need a recent sign-in

Changing the password or the e-mail address, adding or removing a passkey,
enrolling or disabling TOTP (and regenerating backup codes), linking or
unlinking a wallet, ending every session and deleting the account are
refused unless the caller signed in, or confirmed with a passkey or an
e-mailed code, no longer ago than `SENSITIVE_ACTION_MAX_AUTH_AGE_SECONDS`
(Admin → Settings → Security features; 900 by default, `0` turns the check
off). The time is the browser session's (stamped by every sign-in, by the
passkey step-up and by `POST /v1/auth/otp/mfa/verify`) or the passkey
ceremony a first-party token states; a bearer token with neither has no
known time and is refused. The answer is RFC 9470's: `401`,
`WWW-Authenticate: Bearer error="insufficient_user_authentication", max_age=…`
and a body with `error` and `max_age`; the account UI answers it with a
confirmation prompt and repeats the request (`src/auth/recent-auth.guard.ts`).

These routes, `PUT /v1/auth/identity/profile` and the session routes that
end a session take this server's own token only. An access token a
first-party product asked for with this server as its resource reads the
profile, the session list and the passkey list, and changes nothing.

### Confirming an address, and saying "this wasn't me"

- **A sign-up answers the same for every address.** `POST
  /v1/auth/password/register` returns one body (`verification: "pending"`)
  with no token and no signed-in session, whether the address is new, is
  waiting to be verified or already has an account. An account that exists
  is not written to. Its verified owner is told by mail that somebody tried
  to sign up again (that mail waits and counts per mailbox like mail to a
  stranger).
- **Opening a link does nothing.** `/verify-email` and `/not-me` send their
  request when the person presses the button, so a mail scanner or a link
  preview cannot confirm or refuse for them.
- **Who confirms decides what survives.** The server remembers, in the
  session of the browser that sent the sign-up as JSON, that this browser
  chose the password. Confirmed from that session, the account keeps it.
  Confirmed from anywhere else, the password, the name and every session and
  token the account had are removed, and the confirmer gets a one-hour token
  to set a new password (`set_password_token`, used at `/reset-password`).
- **"This wasn't me."** Every mail with a link or a code to an unproven
  address carries a link to `/not-me`. Pressing the button there removes the
  account that was waiting for the address (never a verified or an
  operator-disabled one), drops the unused links and codes for it and puts
  the mailbox on a list (`mail_suppressions`; canonical-address hash,
  reason, source, optional end): no door mails it again. The person who
  started a sign-up for that address can lift it from the browser of that
  sign-up (`POST /v1/auth/mail/allow`), once; said a second time, it stays
  until an operator removes the row. A verified owner of the address keeps
  getting their mail whatever the list says.
- **Unverified accounts are not kept.** An account whose address was never
  confirmed, with no organisation, token, key, agent, passkey, wallet or
  provider identity, older than `UNVERIFIED_ACCOUNT_TTL_HOURS` (default 72)
  is removed by an hourly job when `UNVERIFIED_ACCOUNT_PRUNE_ENABLED` is on.
  It is off by default: the job then logs `account.unverified.prune` with
  `dryRun: true` and the count it would remove. Operator-disabled accounts
  are never removed by it.
- **Headers.** Mail goes out as one-off transactional messages
  (`Auto-Submitted: auto-generated`, `X-Auto-Response-Suppress: All`, a
  text part next to the HTML) with no `List-Unsubscribe`: that header
  promises a list a person can leave, and these messages are sent only
  because somebody asked for that one message.

## Public clients ask before product scopes

A first-party client skips the consent screen only when it is confidential.
A public client (no secret: a CLI, a native or browser application, the
device grant included) cannot be authenticated, so anyone can present its
`client_id` (RFC 9700 §2.1); "first-party" on its row does not say who is
asking. A request through one for anything beyond `openid profile email
offline_access` shows the consent screen (`/v1/oauth/consent/request`;
`prompt=none` answers `consent_required`), and the approval
is remembered per person and client like any other: the same scopes are not
asked again, a wider set is. The device page always lists the scopes being
approved: it puts the user code to `POST /v1/oauth/device/request`, which
answers with the application, the scopes, the code and a single-use ticket
bound to the browser session, and `POST /v1/oauth/device/approve` takes that
ticket and the answer (RFC 8628 §3.3, §5.4). Both need the browser session,
like the consent endpoints; a bearer token alone approves no device. `PUBLIC_CLIENT_CONSENT_REQUIRED` (Admin → Settings → Tokens, on by
default) turns the rule off.

## Clients that name themselves (Client ID Metadata Documents)

The MCP authorization specification (2026-07-28) prefers Client ID Metadata
Documents (draft-ietf-oauth-client-id-metadata-document) over open
registration (RFC 7591), which it deprecates. A `client_id` that is an https
URL with a path names the client's own JSON document; Auth fetches it on the
first `/authorize`.

Anyone can put any URL in `client_id`, so naming a URL makes this server
send a request to it. Three things bound that:

- **Which hosts are read at all.** `CLIENT_ID_METADATA_DOCUMENT_MODE` is
  `allowlist` by default: only a host on
  `CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS` is fetched. A URL on any other
  host is refused with `invalid_client` before a name is resolved or a
  request leaves, and a `client.metadata.refused` security event
  (`reason: host_not_allowed`) records the host, and only the host, that was
  asked for.
- **How a listed host is read** (below).
- **What is kept.** Nothing is stored for a client nobody has approved: what
  the document says is held in memory for its cache lifetime, and the row in
  `oauth_clients` is written when the first authorization code is issued,
  that is, after a person answered the consent screen.

How the document is fetched (`src/oauth/client-metadata-fetch.ts`,
`src/common/safe-fetch.ts`):

- https on port 443 only, no credentials in the URL, no redirect followed
  (not to the same host either).
- Every address the name resolves to is checked on the socket that connects,
  so the address that was checked is the one connected to (DNS rebinding):
  loopback, private, link-local and metadata ranges, CGNAT, unique-local
  IPv6 and the mapped forms of those are refused.
- 16 KiB, 3 seconds a try, and the answer must say it is JSON
  (`Content-Type`). A try that got no answer at all (a timeout, a failed
  connection) is made once more after a short pause, both tries inside 6.5
  seconds. An answer is never asked for twice: not a 4xx, not a 5xx, not a
  document that is refused.
- Nothing of this server's is sent: no cookie, no credential, and a fixed
  `User-Agent` (`oauth-client-metadata-fetch/1.0`).
- A URL is fetched at most once a minute, whatever it answered (the re-fetch
  limit the draft allows in §6.2). Inside that minute a request is answered
  from what that fetch gave; a fetch after it is made. Only an outcome of a
  fetch is kept, and never past the minute: what this server itself decides
  (its limits, its host lists, its rules on names and on authentication) is
  decided again on every request.
- A document that cannot be reached is not a document that changed. When a
  read past the cache lifetime gets no answer (a timeout, a failed
  connection, a 5xx), the document this process accepted last stands in for
  up to 24 hours more: it is held to the host lists and the rules on names
  and authentication as they are now, nothing is written to the row, and
  the `client.metadata.stale_served` security event names the host. Never
  when the host answered: an accepted document replaces the old one, and a
  refused one, or a 4xx, ends it. A `client_id` this process holds no
  accepted document of is not served this way; its caller is answered 503
  `temporarily_unavailable` (reason `document_unavailable`), not
  `invalid_client`. What is held is in memory only, and a restart forgets it.
- Reading the document of a client this server keeps no row for is bounded
  to 5 a minute per source address and 30 a minute overall (per process).
  New rows per day are bounded by `DCR_DAILY_CAP` (counted apart from
  `dcr_*` registrations).
- With `CLIENT_ID_METADATA_FETCH_PROXY_URL` set, the request leaves through
  that relay (below).

What a document may claim:

- The document must carry `client_id` equal to its URL (string comparison),
  `client_name` and 1 to 10 `redirect_uris` (https, or loopback for native
  applications). A redirect URI in a request is matched exactly, the port
  of a loopback URI aside (RFC 8252 §7.3). A document that lists
  `response_types` without `code` is refused.
- How the client authenticates (draft §4.1, §5;
  `src/oauth/client-metadata-auth.ts`):
  `token_endpoint_auth_methods_supported` is read, and the singular
  `token_endpoint_auth_method` when the plural is absent. With neither the
  client is public (`none`); the RFC 7591 default is never applied. A method
  built on a shared secret in either property, or a `client_secret`, refuses
  the document. A document that declares `private_key_jwt`, alone or beside
  `none`, makes a client that must present a client assertion (RFC 7523)
  signed with its key at the token and PAR endpoints; without one it is
  refused. Such a document carries exactly one of `jwks` and `jwks_uri`, and
  no private key material. A public document client that presents client
  authentication is refused. A document that declares neither method is
  refused.
- `jwks_uri` is one more URL the client chose. It is https on port 443 with
  no credentials, its host is held to the same mode and host lists as the
  `client_id` host (when the document is read, and again each time keys are
  fetched), and it is fetched under the rules above: no redirect, addresses
  checked on the socket, a size and a time limit, through the relay when one
  is set.
- A `private_key_jwt` client, registered or made from a document, presents
  the same client assertion at the revocation (RFC 7009) and introspection
  (RFC 7662) endpoints; the assertion may be made out to the issuer, to that
  endpoint or to the token endpoint. It is not accepted there with a secret.
  Both endpoints authenticate the caller as the token endpoint does: a client
  registered for a certificate (RFC 8705) presents it there and is not
  accepted with a secret either.
  A self-registered client (`dcr_*`, a document) is told only about tokens
  issued to it under the caller rule: a redirect URI it chose does not make
  an origin's tokens its own.
- A client that authenticated with its key is not made public by a later
  document. A read that would do so is refused
  (the `client.auth_method.downgrade_refused` security event, with both methods), the row
  stays as it was, and the client is refused until its document declares
  the key method again. Keys may change: that is rotation.
- Only a row a document made is refreshed from a document (the
  `metadataDocument` column). A client registered another way under a
  URL-shaped id is never rewritten.
- The consent screen shows the host of the `client_id` URL beside the name
  the client chose, the "unverified" mark, and a note when every redirect
  URI is a loopback address. No logo of a client this deployment did not
  register as its own is loaded, on the consent screen, in the list of
  connected applications or in the admin table: the browser makes no
  request to a host the client chose (draft §10.9).
- Such a client is treated as self-registered by its `client_id` alone,
  whatever its row says: never first-party, consent is always asked until
  the person has approved the scopes, the scope ceiling is the one of open
  registration, `resource` is required, the third-party refresh ceiling
  applies, and no operator claim or CORS origin comes from it. Its name may
  not read as one of the deployment's own applications.
- The document is re-read when its `Cache-Control: max-age` runs out,
  between 5 minutes and 24 hours. Past its lifetime a client whose document
  cannot be fetched or is invalid is refused rather than served from a
  stale row.

Runtime settings (Admin → Settings → Security features):

- `CLIENT_ID_METADATA_DOCUMENT_MODE`: `allowlist` (default), `open` or
  `off`. `open` reads any public https host, as this server did before the
  list existed; the fetch rules above still apply. `off` refuses every URL
  `client_id`. A value that is not one of the three is `allowlist`.
- `CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS`, default
  `claude.ai,chatgpt.com,vscode.dev`: the hosts the known MCP clients
  publish their documents on. An entry is one exact host name, or
  `*.example.com` for every subdomain of example.com (not example.com
  itself). An emptied list is the default list.
- `CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS`, empty by default: host names
  refused as `client_id`, subdomains included, in every mode. It wins over
  the allow-list and applies to the next request, also for a client whose
  document is still cached.
- `CLIENT_ID_METADATA_DOCUMENTS_ENABLED`, on by default. Off is the same as
  the mode `off`: a URL `client_id` is refused at `/authorize` and at the
  token endpoint (existing sign-ins of such clients stop refreshing), and
  discovery says `client_id_metadata_document_supported: false`.
- `CLIENT_ID_METADATA_FETCH_PROXY_URL`, empty by default: an HTTP CONNECT
  proxy (`http://host:port`, or `https://`, with `user:password@` if it asks
  for it) that metadata fetches leave through, so the host that is fetched
  sees the relay's address and not this server's. The name is still
  resolved and checked here and the relay is asked for the checked address;
  TLS runs through the tunnel against the original name. If the relay cannot
  be reached the fetch fails: it never falls back to a direct connection.
  The value is shown in the admin as set or not set. This repository does
  not ship the relay.

A client on a host that is not listed, which already has a row: if a person
approved it (it has a consent, a refresh token or an agent) it keeps working
from its stored row, and its document is not read while its host stays
unlisted; add the host to the list to have it refreshed again. If nobody
ever approved it, it is refused like any other unlisted host.
`clients-prune` (docs/CLIENTS.md) removes such never-used rows.

Every refusal is a `client.metadata.refused` security event with its reason
(`host_not_allowed`, `host_denied`, `documents_disabled`,
`document_unreachable`, `document_unavailable`, `document_invalid`,
`name_reserved`, `rate_limited`, `daily_cap`) and `details.host`; they are counted by reason on `/metrics`
(`security_event_refusals_total`), and the events list filtered by this event shows
which hosts are being asked for.

## Sender-constrained tokens (DPoP)

RFC 9449. A client that sends a `DPoP` proof with a token request
(`authorization_code`, `refresh_token`, device code, `client_credentials`)
gets an access token bound to its key (`cnf.jkt`, `token_type: DPoP`). For
a public client the refresh token is bound to the same key, and so is every
token it rotates into: it is redeemed only with a proof from that key (no
proof: `invalid_dpop_proof`; another key: `invalid_grant`; neither revokes
the family). RFC 9700 §2.2.2 asks that a public client's refresh tokens be
sender-constrained or rotated; with a proof they are both. A family that
started without a key becomes bound at the first refresh that proves one. A
confidential client's refresh token is not bound (it authenticates
instead); its access token is, when it sends a proof.

A proof is checked as RFC 9449 §4.3 lists: one header, `typ: dpop+jwt`,
ES256/ES384/ES512/EdDSA, an embedded public key with no private parts,
`htm`, `htu` (the request path under `OIDC_ISSUER`, `JWT_ISSUER` or
`MTLS_ISSUER`; the request's own `Host` is not trusted in production),
`iat` within 60 seconds, and a `jti` used once per key and URL (Redis).

Auth's own endpoints (`/v1/oauth/userinfo` and every route behind the JWT
guards) take `Authorization: DPoP <token>` with a proof that also carries
`ath`, the hash of the token. A bound token sent as `Bearer` is refused
with 401, and so is the `DPoP` scheme with a token that is not bound.
`/oauth/introspect` returns `cnf` and `token_type: DPoP` for a bound token.

Two runtime settings (Admin → Settings → Security features):

- `DPOP_ENABLED`, on by default. Off: a proof no longer binds new tokens
  and discovery stops advertising `dpop_signing_alg_values_supported`.
  Tokens that are already bound stay bound: a bound refresh token still
  needs its key, a bound access token still needs a proof here.
- `DPOP_REQUIRED_FOR_PUBLIC_CLIENTS`, off by default. On: a public client
  (`inite-cli`, a self-registered or metadata-document client) gets no
  token without a proof. Turn it on once every such client sends proofs and
  every resource server they call verifies them; until then it locks out
  clients that have not been updated, including their existing sign-ins.

Refused proofs are audited as `token.failed.dpop_invalid`,
`token.failed.dpop_binding` (a bound refresh token without its key) and
`resource.failed.dpop` (Auth's own endpoints), each with a reason code
(`replayed`, `htu`, `htm`, `iat`, `key_mismatch`, `bearer_downgrade`, …).
The proof and the token are never logged.

## Asking for more later (step-up)

A client that needs another scope asks again with the scopes it had plus the
new ones (MCP authorization, "Step-Up Authorization Flow"). The consent
screen then puts only the scopes this person has not approved for that
client as the question and lists the ones already allowed apart
(`new_scope` and `approved_scope` of `/v1/oauth/consent/request`). An
approval is added to the earlier one, a refusal leaves it as it was, and the
code is issued for the whole request. An approval is remembered for the
resource the request named (RFC 8707;
draft-ietf-oauth-client-id-metadata-document §10.12): an approval for one
resource does not answer a request for another, for any client, and an
approval of a request that named no resource answers only requests that name
none (`oauth_consent_resources`, one row per approved resource under the
consent row; disconnecting the application removes them all). Approvals from
before that table existed were carried over where the `consent.granted`
security event shows the resource and the scopes the person was shown;
otherwise the person is asked once for that resource. `GET
/v1/oauth/consents` lists each resource with its scopes. A refresh token keeps the scope of the
authorization it came from: it never gains what was approved later, and the
`scope` parameter of a refresh request cannot add anything. Auth's own
machine routes answer a token that lacks their scope with 403 and
`WWW-Authenticate: Bearer error="insufficient_scope", scope="…",
resource_metadata="…"` (RFC 6750 §3.1, RFC 9728 §5.1).

## Product scopes need an organisation

A client's `allowedScopes` says what the client may ask for, not who is
asking. A product reads the `org` claim as the tenant it works in, so a
person's token carries a product scope (`brain:*`, `fund:*`, a product's
`:read`/`:write`, …) only when it also names an organisation: an active
membership, a personal workspace included (`src/oauth/scope-entitlement.ts`).

- Without an organisation the product scopes are left out and the sign-in
  still completes (RFC 6749 §3.3; the response's `scope` says what was
  granted). The access token, the response and the stored refresh token
  agree, so a refresh does not bring a scope back; nor does a token exchange,
  and the consent record keeps only what could be granted. Each omission is a
  `token.scopes_withheld.no_organisation` audit row and security event.
- Not affected: the scopes in `SCOPES_WITHOUT_ORGANISATION` (default: the
  OIDC baseline, `telegram`, `wallet:pay`, `billing:account` — they name the
  person or open the person's own account), and machine tokens
  (client_credentials), which have no person.
- A customer is not left without one: while
  `PERSONAL_WORKSPACE_PROVISIONING_ENABLED` is on, a request for any product
  scope gives an account with a verified e-mail
  (`PERSONAL_WORKSPACE_REQUIRES_VERIFIED_EMAIL`) its personal workspace
  first, and the scopes with it. An account with no proven contact gets the
  sign-in and the identity scopes only, until it verifies an address and
  signs in again.
- `PRODUCT_SCOPES_REQUIRE_ORGANISATION` (Admin → Settings → Tokens, on by
  default) turns the rule off. It applies while `RBAC_TOKEN_CLAIMS_ENABLED`
  is on; with that off no token names an organisation and the rule is idle.

## Admin-level scopes

A client's `allowedScopes` bounds what the client may ask for. The scopes in
`ADMIN_LEVEL_SCOPES` (`src/oauth/admin-scopes.ts`: `brain:admin`,
`brain:read_pii`, `brain:erase`, `brain:forget`, `brain:retention`,
`brain:tenants`) are additionally bound to the person: a user token carries
one only when the person is `owner` or `admin` of the organisation the token
names (`org_role`), or a platform operator (`platform_role: "superadmin"`).
Anyone else gets the token without them. The owner of a personal workspace
is its owner. Machine tokens (client_credentials) are bounded by the client
alone. Token exchange applies the same rule to a person's subject token and
carries `platform_role` across.

## Metrics scrape

`GET /metrics` (Prometheus text format) is answered to a machine only: a
`client_credentials` token that holds `metrics:read`. The scope is issued
only to a first-party client an operator marked as a machine operator
(Admin → OAuth clients; `allowedGrants: client_credentials`,
`allowedScopes: metrics:read`), never to a self-registered client and never
in a person's token, and it is not advertised in discovery. The scraper
fetches the token itself; in Alloy or Prometheus that is the `oauth2` block
of the scrape job:

```alloy
prometheus.scrape "auth" {
  targets      = [{ __address__ = "inite-auth-service:3002" }]
  metrics_path = "/metrics"
  oauth2 {
    client_id          = "<the monitoring client>"
    client_secret_file = "<path to its secret>"
    token_url          = "http://inite-auth-service:3002/v1/oauth/token"
    scopes             = ["metrics:read"]
  }
}
```

The route is not routed by the reverse proxy, and a request that carries a
forwarded header is still answered 404 before any token is read. The check
is the token alone (no database read), so a scrape answers while the
database is down; a client that loses the scope is out when its token
expires.

## Which token opens what

Auth's own endpoints accept only tokens made for Auth; a machine operator is
an explicit, marked, audited client with granular read scopes; an operator's
power travels only through marked clients. The rules, the routes and the
upgrade grace are in [docs/TOKEN-ACCEPTANCE.md](docs/TOKEN-ACCEPTANCE.md).

## Refresh-token reuse grace

Every refresh rotates the refresh token; presenting a revoked one is
treated as theft and revokes every live refresh token of that user for
that client (RFC 6819 §5.2.2.3). Several processes sharing one sign-in
(CLI agents, IDE plugins, parallel sessions) refresh at the same moment,
and the loser presents a token revoked a moment ago. RFC 9700 §4.14.2
allows a short grace for such concurrent requests, and we take it:

- Within `REFRESH_REUSE_GRACE` of the rotation (default 30 s, `0` = off,
  at most 60 s; Admin → Settings → Tokens), the **same client**
  presenting an unexpired token revoked **by rotation** gets back the
  **same pair** that rotation returned (the reuse-interval pattern of
  Auth0 and Okta), as long as that child refresh token is still live.
  Nothing new is minted: one chain, however many processes race, and no
  limit to wear out over a sign-in's life.
- To hand the pair back, the rotated row keeps it for the window only,
  AES-256-GCM encrypted under `FIELD_ENCRYPTION_KEY` (`FieldCrypto` v1
  envelope, bound to that row), never in plaintext. Without the key
  nothing is kept and the grace is off. The kept pair (both columns) is
  set to null:
  - by every revoke that reaches the token's family, in the same scope:
    the theft branch, logout (back-channel), password change, the admin's
    revoke-all, a consent revoke, session revoke (one session: the pair on
    it and on its parent; all sessions), `/oauth/revoke` (the pair on the
    token and on its parent) and an authorization-code replay;
  - when the child rotates normally (the pair could never be returned
    again);
  - on any read after `graceReplayUntil`;
  - by the hourly cleanup, for every pair past `graceReplayUntil`.

  A successful grace read does not erase it: other processes in the same
  race still need it until the window ends.
- The access token handed back is the winner's own (still valid, with
  `expires_in` reduced to what is left of its life), not a fresh one: a
  replay never adds a bearer token in circulation.
- Within the window, if the child has already been rotated, the replay
  is refused with `invalid_grant` and nothing is revoked (logged). If the
  child was revoked (theft, logout, `/oauth/revoke` of it), nothing is
  returned and the replay is theft as before.
- Another client's token is refused (`invalid_grant`) as before. After
  the window, or for an expired token, a replay is theft as before.
- The child's liveness is checked with a conditional update, so a family
  revoke that committed first wins.
- Grace replays are logged and audited (`token.refreshed.grace_reuse`),
  and so is the theft branch (`token.failed.refresh_reuse`).

**Risk accepted:** a thief replaying a stolen refresh token within the
same window, with the client's credentials (public clients have none),
gets the same pair as the owner rather than tripping the family revoke.
The next replay outside the window, by either of them, trips theft.

**Residual race (not new):** a family revoke (theft branch, logout,
consent revoke) is one `UPDATE … WHERE revoked = false` and sees only
rows that existed when its statement took its snapshot. A rotation whose
child row is inserted after that snapshot (whether the rotation started
before the revoke or while it was running) is missed, and the new child
survives the revoke. A rotation that finds its parent already revoked by
a committed revoke fails its claim. Plain rotation had this race before
the grace existed. Closing it needs the revoke side to lock the family
(or the rotation to re-check after its insert under a family lock).

## Known limitations (SOTA gaps)

Items below are tracked but not blocked. Open an issue or pull
request when one becomes pressing — the rationale is captured here
so future operators don't re-derive it.

### 1. DPoP is not yet enforced by every resource server

**Status:** Auth issues and verifies sender-constrained tokens (see
"Sender-constrained tokens" above); the resource servers behind it adopt
the check one by one.
**Risk:** A resource server that does not know DPoP accepts a bound access
token as a bearer token (RFC 9449 §7.2), so a leaked access token is usable
there until it expires. The refresh token of a public client is protected
regardless: it is redeemed at Auth, which always asks for the key. The user
access-token TTL is configurable (`JWT_ACCESS_TOKEN_EXPIRY`, Admin →
Settings → Tokens): 10 minutes by default. `expires_in` reports the
configured TTL.
**Not implemented:** server-provided nonces (`DPoP-Nonce`, RFC 9449 §8/§9);
binding the authorization code to a key (`dpop_jkt`, §10); the per-client
`dpop_bound_access_tokens` registration flag (§5.2); a proof on token
exchange (RFC 8693) and on the demo grant, which issue bearer tokens.

### 2. Token revocation cache for M2M JWTs

**Status:** By subject and by client, implemented: the revocation feed
(docs/REVOCATION.md) has every resource server that reads it refuse the
tokens of a disabled account, of ended sessions and of a suspended client
within seconds. By single token (`jti`), not implemented; what follows is
about that.
**Risk:** If a machine client's secret leaks AND the operator
rotates it via the admin UI, the OLD JWT remains valid until its
exp: up to the M2M TTL (`JWT_M2M_ACCESS_TOKEN_EXPIRY`, 5 minutes by
default). User-flow tokens revoked at sign-out likewise live until
their exp: up to `JWT_ACCESS_TOKEN_EXPIRY`, 10 minutes by default (1 hour
on INITE's deployment once #287 has shipped). During that window, an attacker who
already holds the JWT keeps full access.
**Why deferred:** Token TTLs are short and configurable, so the
exposure window is bounded. A Redis-backed jti revocation list
that introspection callers check would close the gap, but adds a
hot dependency and per-request latency.
**Trigger to ship:** when the threat model includes
secret-leak-then-rotation as a recovery procedure (currently we
assume the JWT itself is recoverable via TTL drain).

### 3. Outbox / retry queue for cross-service cascades

**Status:** Not implemented (callers swallow failures + log).
**Risk:** When `smar-chat-backend` calls `brain.forgetEntity()`
after a user account deletion, a transient brain outage leaves
orphan facts. The local delete is committed; the cascade isn't
retried automatically.
**Why deferred:** Compliance can be satisfied by the `gdpr_forget_log`
audit table — operators query failing rows and re-run cleanup
manually. A persistent outbox + retry worker is correct
architecture but a larger build.
**Trigger to ship:** when a regulator demands automated
remediation evidence for failed GDPR cascades.

### 4. Token-provider cache invalidation on secret rotation

**Status:** Not implemented (callers see staleness until token TTL).
**Risk:** When an operator rotates a machine client's secret, every
backend instance that holds a cached JWT keeps using the old one
until expiry. Not a security risk (old JWT is still validly signed),
but a developer-experience pitfall during incident response.
**Why deferred:** Same short-TTL argument as #2. A Redis pub/sub
channel announcing rotations would let SDK clients invalidate
in-process caches instantly, at the cost of a Redis dependency.
**Trigger to ship:** when rotation latency becomes operationally
painful.

### 5. Constant-time client lookup

**Status:** ✓ Shipped. `validateClient` pays one dummy `bcrypt.compare`
on the no-client-found path so response time matches the
wrong-secret path — see `TIMING_DUMMY_HASH` in `oauth.service.ts`.
An attacker can no longer enumerate valid `client_id` values via
response-time deltas.

## Reporting

Security disclosures: security@inite.ai (PGP key available on
request). Coordinated disclosure window: 90 days from
acknowledgement, extendable on mutual agreement.
