# First-party OAuth clients: `clients/*.json`

Every first-party OAuth client is a manifest in `clients/`. `scripts/clients-apply.ts`
reads them, compares them with the `OAuthClient` rows (dynamic `dcr_*` clients
are ignored) and prints the difference. Nothing is written without `--apply`.

| Mode | What it does | Exit code |
|---|---|---|
| (none) | dry run: prints the diff, writes nothing | 0 |
| `--check` | prints the diff, writes nothing | 0 in sync, 2 on any drift (incl. unmanaged rows) |
| `--apply` | backs up the rows it touches to `clients-backup-<ts>.local.json` (chmod 600), then writes the diff in one transaction | 0 |
| `--apply --rotate <clientId>` | as `--apply`, plus a new secret for that client; the previous hash stays valid for two hours | 0 |

## Three shapes of manifest

**A product people sign in to** (the default): `origins` and nothing else in
the usual case. Everything follows from the family convention in
`src/clients/manifest.ts`: `<origin>/callback`, the back-channel on the first
origin, the OIDC baseline scopes (`openid profile email offline_access`) plus
any `scopes`, grants `authorization_code refresh_token`, confidential with
`client_secret_post`. Unknown keys are refused, at the top, in `overrides` and
in `secret`.

**A machine client** (`"kind": "machine"`): a backend that calls another
service as itself and signs no one in, e.g. `break3-backend` calling billing.

```json
{
  "clientId": "break3-backend",
  "name": "Break3 backend (billing service client)",
  "kind": "machine",
  "repo": "inite-ai/break3-backend",
  "scopes": ["billing:checkout", "billing:commitments"],
  "audiences": ["https://billing.inite.ai/v1/services"],
  "secret": { "name": "BILLING_AUTH_CLIENT_SECRET" }
}
```

It derives no redirect URIs, no back-channel, grants exactly
`client_credentials`, scopes exactly as listed (no OIDC baseline; an OIDC
scope is refused), audiences as listed, confidential with `client_secret_post`.
`scopes` and `audiences` (https, on a family domain) are required; `origins`,
`overrides`, `outsideFamily`, `customerLane`, `customerLanePrefix`,
`orgsPrefix` and `demoPersonas` are refused.

**A public client** (`overrides.public: true`): a sign-in with PKCE and no
secret, auth method `none`. It is written as a product manifest whose
override says so, with its reason, e.g. `floripa`:

```json
"overrides": {
  "reason": "the floripa-bot portal signs in as a public PKCE client ...",
  "public": true,
  "callbackPath": "/api/auth/inite/callback",
  "grants": ["authorization_code"],
  "scopes": ["openid", "profile", "email"],
  "backchannelLogoutUri": null
}
```

A public manifest must set `backchannelLogoutUri` to `null` (a public client
is never notified), and may not carry `secret`, `client_credentials` or token
exchange. clients-apply never delivers a secret for it: a new public client is
created with the hash of a throwaway value nobody receives (the column is
required), and `--rotate` on it is refused.

Overrides, for every product manifest:

| Override | Effect |
|---|---|
| `callbackPath` | replaces `/callback` on every origin |
| `extraRedirectUris` | redirect URIs kept in addition, during a migration |
| `backchannelLogoutUri` | a back-channel on another host, or `null` for none |
| `grants` | replaces the default grants |
| `scopes` | replaces the baseline: exactly these scopes; keeps `openid`; not together with top-level `scopes` |
| `public` | `true`: public client, auth method `none` (see above) |

`offline_access` among the scopes needs the `refresh_token` grant.

## Locally (repo checkout, ts-node)

```sh
DATABASE_URL=postgresql://... npm run clients:apply
DATABASE_URL=postgresql://... npm run clients:apply -- --check
DATABASE_URL=postgresql://... npm run clients:apply -- --apply
```

## In the production container

The image carries the compiled script (`dist/cli/scripts/clients-apply.js`, built
by `npm run build` through `tsconfig.scripts.json`) and the manifests of the
commit it was built from (`dist/cli/clients/`). `DATABASE_URL` is already set in
the container. Deploy the reviewed commit first: the container applies the
manifests it was built with, not the ones on your machine.

```sh
docker exec inite-auth-service node dist/cli/scripts/clients-apply.js            # dry run
docker exec inite-auth-service node dist/cli/scripts/clients-apply.js --check    # exit 2 on drift
docker exec inite-auth-service node dist/cli/scripts/clients-apply.js --apply    # write it
```

`--apply` leaves its backup inside the container, in `/app`. Copy it out and
remove it (the name is printed on the `backup of N row(s):` line):

```sh
docker cp inite-auth-service:/app/clients-backup-<ts>.local.json .
docker exec inite-auth-service rm /app/clients-backup-<ts>.local.json
```

### New clients and rotations: secrets

A dry run, `--check`, and an `--apply` that creates no client and rotates
nothing never mint a secret and never call `gh`. A new client or `--rotate`
mints one, and by default hands it to `gh secret set` over stdin. The image has
no `gh`, so there that step fails before any row is written (the database stays
as it was). In the container, use the file sink instead:

```sh
docker exec inite-auth-service node dist/cli/scripts/clients-apply.js --apply --secret-sink file
docker exec inite-auth-service node dist/cli/scripts/clients-apply.js --apply --rotate inite-rent --secret-sink file
```

The plaintext goes to `/app/client-secrets.local.env` (chmod 600), never to
stdout, one line per secret: `<CLIENT_ID_UPPER>_<secret.name>=<value>`.
Move it where it belongs without printing it, then delete the file. For
`inite-rent` (`"repo": "inite-ai/initerent"`, `"secret": {"name": "OAUTH_CLIENT_SECRET"}`),
from a machine with `gh`:

```sh
ssh <prod> docker exec inite-auth-service sed -n 's/^INITE_RENT_OAUTH_CLIENT_SECRET=//p' /app/client-secrets.local.env \
  | gh secret set OAUTH_CLIENT_SECRET --repo inite-ai/initerent
ssh <prod> docker exec inite-auth-service rm /app/client-secrets.local.env
```

(`--env <environment>` on `gh secret set` when the manifest names one.)

Or run the new-client/rotation step from a machine that has `gh` and reaches
the database (`npm run clients:apply -- --apply`), where the secret goes
straight to the client's repository.

## Clients that name themselves, and pruning the unused ones

Not every client is in `clients/`. An MCP client can name itself with a URL
as its `client_id` (a Client ID Metadata Document). Which hosts may do that
is a runtime setting, not a manifest (Admin → Settings → Security features;
the rules are in [SECURITY.md](../SECURITY.md#clients-that-name-themselves-client-id-metadata-documents)):

| Setting | Default | What it does |
|---|---|---|
| `CLIENT_ID_METADATA_DOCUMENT_MODE` | `allowlist` | `allowlist`: only listed hosts are fetched. `open`: any public https host. `off`: no URL `client_id` |
| `CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS` | `claude.ai,chatgpt.com,vscode.dev` | exact host names, or `*.example.com` for subdomains |
| `CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS` | empty | refused in every mode, subdomains included |
| `CLIENT_ID_METADATA_FETCH_PROXY_URL` | empty | an HTTP CONNECT relay the fetch leaves through; empty is a direct connection |

To let another MCP client in: read its metadata URL yourself, check it is
the client's own host, and add that host to the allowed list. To see which
hosts are being asked for and refused, filter the security events by
`client.metadata.refused`: `details.host` is the host, `reason` says why.

A URL client gets a row only when a person approves it. Rows left from
before that rule (a URL somebody named once and nobody approved) open
nothing; `clients-prune` lists and removes them:

```bash
npm run clients:prune                                                   # dry run: what would be removed
docker exec inite-auth-service node dist/cli/scripts/clients-prune.js             # the same, in the container
docker exec inite-auth-service node dist/cli/scripts/clients-prune.js --apply     # remove them
docker exec inite-auth-service node dist/cli/scripts/clients-prune.js --prefix test-flow-   # also consider these ids
```

It considers clients whose `client_id` is a URL, plus any `--prefix`. It
removes only a public client with no credential that no manifest manages,
that is not first-party, holds no operator power, is bound to no company
and has no consent, refresh token, authorization code, agent, device
authorization or successful event. Everything else is printed as kept, with
the reason. The delete repeats the condition, so a client approved between
the listing and the delete stays.

## Telegram sign-in for a product

A product whose people sign in with Telegram has a bot bound to its client in
`TELEGRAM_BOTS` (`deploy/docker-compose.prod.yml`), with the token in its own
org secret `<NAME>_TELEGRAM_BOT_TOKEN` read into `TELEGRAM_BOT_TOKEN_<NAME>`.
Two ways in, both ending in an ordinary INITE session and token:

- **Mini App** (`POST /v1/auth/telegram/webapp`): the product's own page
  inside Telegram sends `initData`. Nothing to set in BotFather beyond the
  Mini App itself. A Mini App has no screen of this server's, so an account
  it creates has no e-mail address. It is issued a code all the same: the
  `initData` verified against the bot's token is the proof of who the
  person is, so the rule that holds an account without an address
  (`SIGNUP_REQUIRE_EMAIL_FOR_TOKENS`) and the Turnstile challenge of the
  sign-in pages do not apply to it. New accounts created this way count
  against `SIGNUP_NO_EMAIL_HOURLY_LIMIT` (default 5 an hour for everyone
  together; past it a new person gets 429 `signup_rate_limited` until the
  hour ends, and people who have an account sign in as before). Raise it in
  Admin → Settings → Sign-up protection for a product that expects more
  new people an hour (SECURITY.md).
  An account with two-step sign-in on (an authenticator app) is not issued
  a code here: the answer is 403 `second_factor_required`, because there
  is no page of this server inside a Mini App to ask for the code on. The
  product sends that person through its ordinary `/authorize` sign-in,
  where the second step is shown.
- **Login Widget on auth.inite.ai/login**: shown when the `/authorize` in
  flight is for a client with a bound bot (`GET /v1/auth/telegram/bots`). The
  page and the widget's callback are both on auth.inite.ai, so in BotFather:

  ```
  /setdomain  → choose the bot → auth.inite.ai
  ```

  A bot has one domain. A bot set to auth.inite.ai can no longer show a
  Login Widget on the product's own site; the product sends people to
  INITE sign-in instead (its `/authorize`), where the widget is.

## Storefront orgs (`customerLanePrefix`)

A product whose tenants' customers sign in on a storefront (`customerLane:
true`) keeps those tenants' orgs itself once its manifest names a prefix:

```json
{ "customerLane": true, "customerLanePrefix": "shop-" }
```

The derived row then also gets the `client_credentials` grant and the
`customer-lane:orgs` scope (never list that scope by hand; prefixes are unique
across the manifests). With a machine token for that scope the product calls:

- `PUT /v1/customer-lane/orgs/<prefix><storefront slug>` with
  `{ "name", "tenantId", "active" }`: creates the tenant's org or brings it to
  this slug, name and state. Idempotent; `companyId` is `<clientId>:<tenantId>`;
  `active: false` closes the org to customer sign-in. A slug held by any org
  that is not this client's (or by another of its tenants) is `409 slug_taken`.
- `GET /v1/customer-lane/orgs`: the client's own orgs, for a backfill diff.

Only `organizations` rows are written; memberships, roles and API keys never.
Products call it through `@inite/auth/storefrontOrgs` (inite-shared). Rules:
`src/customer-lane/storefront-orgs.ts`; design: issue #304.

## App orgs (`orgsPrefix`)

A product whose tenants are teams (a training centre with its admins,
trainers and learners) keeps that team in INITE ID instead of a members
table of its own, once its manifest names a prefix:

```json
{ "orgsPrefix": "edu-" }
```

Any product manifest may carry it, lane or not; a machine manifest may not.
The derived row then also gets the `client_credentials` grant and the
`orgs:manage` scope (never list that scope by hand; it cannot be
self-registered nor put on an org API key). Every `orgsPrefix` and
`customerLanePrefix` across the manifests is unique, and none overlaps
another (`club-` and `club-x-` would share slugs).

With a machine token for that scope, from an active client that still has a
prefix (looked up on every call), the product calls `/v1/app-orgs`. An org is
the caller's when `metadata.app.owner` is its client id and `companyId` is
`<clientId>:<tenantId>`; any other org, and its members, roles and invites,
is `404 org_not_found`. People are addressed by their DID (`sub`), never by
auth's user id.

| Route | Body | Answer |
|---|---|---|
| `PUT /:slug` | `{ name, tenantId, active? }` | `{ id, slug, name, tenantId, active }`; idempotent create, rename or move |
| `GET /` | | `[{ id, slug, name, tenantId, active }]`, the caller's orgs |
| `GET /:slug` | | `{ id, slug, name, tenantId, active }` |
| `GET /:slug/members` | | `[{ sub, role, status }]` |
| `PUT /:slug/members/:sub` | `{ role }` | `{ sub, role, status }`; add or change the role. While the runtime setting `APP_ORG_MEMBER_NEEDS_ACCEPTANCE` is on (default off), a person who is not an active member yet is added with `status: "pending"` (the first member of an empty org is active at once) |
| `POST /:slug/members/:sub/accept` | | `{ sub, role, status: "active" }`; the person takes up a pending membership. `Inite-Actor` must be that person's DID |
| `DELETE /:slug/members/:sub` | | `204` (also when not a member) |
| `GET /members/:sub` | | `[{ id, slug, tenantId, role }]`: the caller's orgs the person is an active member of |
| `GET /:slug/roles` | | `[{ slug, name, permissions, system }]`, system roles first |
| `PUT /:slug/roles/:role` | `{ name, permissions[] }` | `{ slug, name, permissions, system: false }` |
| `POST /:slug/invites` | `{ email, role, invitedBy?, ttlDays? }` | `{ id, token, expiresAt }` |
| `GET /:slug/invites` | | `[{ id, email, role, expiresAt, invitedBy }]`, pending only |
| `DELETE /:slug/invites/:id` | | `204`; revoke |
| `POST /invites/accept` | `{ token, sub }` | `{ id, slug, tenantId, role }` |
| `POST /:slug/transfer` | `{ to }` | `[{ sub, role, status }]`: `to` becomes an owner, the acting owner an admin; `Inite-Actor` required |

- A role is a system role (`owner`, `admin`, `member`, `viewer`, `customer`)
  or one of the org's custom roles; a custom role never takes a system slug
  (`400 reserved_role`), and a permission is never the bare `*`.
- The last active `owner` can be neither removed nor demoted, by a PUT, a
  DELETE or an accepted invite: `409 last_owner`.
- An invite's token is in the create answer only; auth stores its SHA-256.
  It lives 14 days by default, `ttlDays` at most 30. Accepting needs the
  person with DID `sub` to have a verified email equal (case-insensitive) to
  the invite's; the membership is written with the invite's role and the
  invite marked accepted in one transaction. The product mails the invite
  itself: auth sends nothing.
- **Who may change whom is auth's to decide**, the same for every product.
  A write made on a person's behalf (a member PUT or DELETE, an invite or
  its revoke, a custom role, a transfer) names that person in the
  `Inite-Actor: <DID>` header, and auth refuses it when:
  the person is not an active member whose role grants
  `org:members:manage` (`org:roles:manage` for custom roles), or would give
  an `org:` permission they lack (`403 forbidden_actor`); they change or
  remove themselves (`403 self_change`; an owner uses `/transfer`); the
  role given, changed or taken away manages the org (it grants
  `org:members:manage` or `org:roles:manage`, as `owner` and `admin` do)
  and they are not an owner (`403 owner_only`). Without the header the
  product acts by itself (a seed, the owner it sets when a tenant opens, an
  operator's script) and these rules do not apply. The audit carries
  `metadata.actor`: the DID, or null.
- Refusals answer `{ error, error_description, code }`: `invalid_request`,
  `invalid_slug`, `invalid_role`, `reserved_role` (400); `email_unverified`,
  `email_mismatch`, `forbidden_actor`, `owner_only`, `self_change` (403); `org_not_found`, `unknown_user`, `invite_not_found`,
  `not_member` (404, also for a revoked invite); `slug_taken`, `last_owner`,
  `invite_used`, `conflict` (409); `invite_expired` (410).
- Every write and every refusal of one is audited as `app_orgs.*`
  (`org_upsert`, `member_upsert`, `member_remove`, `role_upsert`,
  `invite_create`, `invite_revoke`, `invite_accept`, `owner_transfer`), with no email or token.

Products call it through `@inite/auth/appOrgs` (inite-shared). Rules:
`src/app-orgs/app-orgs.ts`; design: issue #350.

## Demo personas (`demoPersonas`)

The family's demo has three personas every product's client may ask the demo
grant for: `owner` (Ana, org role `owner`), `manager` (Bruno, `admin`) and
`staff` (Carla, `member`). A product with other roles declares its own list,
and the grant then issues for exactly that list:

```json
{
  "clientId": "inite-health",
  "demoPersonas": [
    { "key": "owner",        "orgRole": "owner",  "name": "Ana Demo" },
    { "key": "manager",      "orgRole": "admin",  "name": "Bruno Demo" },
    { "key": "doctor",       "orgRole": "member", "name": "Carla Demo" },
    { "key": "nurse",        "orgRole": "member", "name": "Dora Demo" },
    { "key": "receptionist", "orgRole": "member", "name": "Elisa Demo" }
  ]
}
```

An entry is three fields and nothing else (`src/organizations/demo-personas.ts`):

| Field | Rule |
|---|---|
| `key` | a slug of at most 32 characters (`nurse`, `partner_agent`); unique in the list. It is the `demo:<key>` the product asks for and the token's `demo_persona` |
| `orgRole` | `owner`, `admin`, `member` or `viewer`: the account's role in the demo org, the token's `org_role`. Not the product's role: the product's demo seed gives the persona's account its real role (nurse, accountant) in the product's own tenant row |
| `name` | the account's display name |

What holds whatever a manifest says:

- At most 12 personas a client. An unknown field, a repeated key, a role
  outside the four or a malformed entry fails `clients:apply`; the same
  declaration found in the database gives that client no demo at all
  (`client_personas_invalid` in the audit), the family's three included.
- `owner`, `manager` and `staff` in a list are the family's accounts with the
  org role they always had. An entry cannot give one of them another role.
- Any other key is an account of that client alone,
  `<key>.<product>@demo.invalid`, marked with the client's id. Two products
  that both declare `agent` get two accounts, and neither reaches the other's.
- A persona's token is the demo token and nothing more: two hours, no refresh
  token, scope `openid profile <product>:read`, `demo: true`, no
  `platform_role`, refused by every endpoint of this server and by every
  other grant. A declaration has no field for a scope, a platform role or
  another org.
- A key the client does not list is refused with `invalid_grant`
  (`persona_not_declared`), `staff` included when the list leaves it out.
- Never on a machine or a public client.

To add a persona to a product:

1. Add the entry to `clients/<id>.json` in a PR. A product that had no
   `demoPersonas` lists the family's personas it keeps as well.
2. After the merge, where `DATABASE_URL` reaches the auth database:
   `clients-apply --apply` writes the row, then `seed-demo-org --apply` with
   `DEMO_ORG_SEED=1` writes the persona's account (no credential, a member of
   the demo org with the declared role). Both are compiled into the image
   (`node dist/cli/scripts/<name>.js`) and both print what they would write
   when run without `--apply`. Until
   the account exists the key is refused (`persona_not_demo`); the other
   personas keep working.
3. The product declares the same persona in its own repo (`@inite/auth`
   `defineDemoPersonas`: key, name, its real role, where it lands) and seeds
   its seat. `demoRegistration(personas)` there prints the list this manifest
   must hold, and the product's test compares the two.

A persona taken out of a manifest is refused from the next `clients:apply`;
its account stays, without a credential, and no client can ask for it.

## Partner roles from a product (`roles:partner`)

A product that approves partners (inite.ai) puts two roles on the person's
account without the superadmin roles API: `partner` and `partner:<code>`.
Its manifest lists the scope (`"scopes": ["roles:partner", ...]`); it is
never granted to a dynamically registered client and cannot be put on an org
API key. With a machine token for that scope the product calls:

- `POST /v1/service/users/partner-role` with
  `{ "email", "code", "action": "grant" | "revoke" }`. The account is found
  by a verified email, case-insensitive; none is `404 no-account` (no user is
  created), two that differ only by case are `409 ambiguous-account`. `grant`
  adds the two roles; `revoke` removes `partner:<code>`, and `partner` only
  when no other `partner:*` is left. Every other role, `isAdmin` and every
  other metadata key stay as they are. Idempotent (`changed: false`), audited
  as `service.user.partner_role`, 60 calls a minute.
  Answer: `{ "userId", "roles": <the account's partner roles>, "changed" }`.

The roles are in `metadata.roles`, read at every issue, so the person's next
sign-in or refresh carries them. Rules: `src/service-roles/partner-role.ts`.
