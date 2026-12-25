# Roles in a token: which claim says what

A person's access token (and ID token) says three different things about
roles. A resource server must read the one that answers its question.

| Question | Claim | Values |
|---|---|---|
| Is this an operator of the platform itself? | `platform_role` | `"superadmin"`, or absent |
| What is this person in the organisation the token is for? | `org_role`, together with `org_id` (and `org`, `org_slug`) | `owner`, `admin`, `member`, `viewer`, `customer`, or a custom role of that organisation |
| What roles does the account itself carry? | `roles` | `user`, `partner`, `partner:<code>`, ... plus the `org_role` of the token's organisation |

Rules the issuer keeps:

1. `platform_role` comes from the account's own row (`users.metadata`:
   `isSuperadmin: true` or the `superadmin` role). A membership never sets it.
2. `org_role` is the person's role in the one organisation named by `org_id`.
   Everyone who signs up owns a personal organisation, and an owner can make
   anyone `admin` of theirs, so `org_role: "owner"` or `"admin"` means
   "administers that tenant" and nothing more.
3. `roles` never contains `admin` or `superadmin` unless the token also says
   `platform_role: "superadmin"`. An organisation role enters `roles` only for
   the organisation the token names; a role held in another organisation is
   not in the token at all.
4. The bare `admin` scope is issued in a person's token to a platform operator
   only. The scopes of this server's machine doors (`scim:read`, `scim:write`,
   `roles:partner`, `orgs:manage`, `customer-lane:orgs`) are never issued in a
   person's token.
5. Token exchange (RFC 8693) carries `org`, `org_id`, `org_role`, `org_slug`,
   `demo`, `roles` and `platform_role` from the subject token. Introspection
   returns `org_role` and `platform_role` beside `roles`.
6. With `OPERATOR_REQUIRES_PASSKEY` on, rules 1, 3 and 4 hold only for a grant
   with a recent passkey sign-in: otherwise an operator account's token is an
   ordinary user's. A token that says `platform_role` then also carries `amr`
   and `auth_time` and is short-lived. See
   [OPERATOR-PASSKEY.md](OPERATOR-PASSKEY.md).

## Which organisation a token names

One rule, in `src/oauth/token-organisation.ts`:

1. The client's tenant, when the person is an active member of it. A
   `customer` membership is named only through that tenant's customer-lane
   client; no other client's token says `org_role: "customer"`.
2. Otherwise a staff membership: an organisation the client keeps itself,
   then the person's personal workspace, then the rest, oldest first. Never a
   `customer` membership, never an app organisation another client keeps.
3. Otherwise the personal workspace, when the request calls for one; else the
   token names no organisation.

Only active memberships count. A membership that waits for the person's
agreement (`status: "pending"`, a direct add through `/v1/app-orgs` while
`APP_ORG_MEMBER_NEEDS_ACCEPTANCE` is on; off by default) is in no token.

A token whose `org_role` is `customer` carries no product scope: it keeps
what a token without an organisation keeps (`SCOPES_WITHOUT_ORGANISATION`).

An organisation cannot name a role of its own `partner`, `staff`, `operator`,
`support`, `superadmin` or another reserved word
(`src/rbac/reserved-roles.ts`). A role row made before that rule is said in
`org_role` as `custom:<name>` and is left out of `roles`.

## Migration for resource servers

Before this rule, `roles` was the union of the account's roles and the
person's role in every organisation they belonged to, and named none of them.
A resource server that read `roles` containing `admin` as "platform admin"
admitted the admin of any organisation.

- "Is a platform operator": read `platform_role === "superadmin"`. Do not read
  `roles`, and do not read a scope.
- "Administers this tenant": read `org_role` in (`owner`, `admin`) and compare
  `org_id` (or `org`) with the tenant the request is for.
- A reader of `roles` containing `admin` as "tenant admin" must move to
  `org_role`: such a person's `roles` no longer says `admin`.
- The demo personas follow the same rule: the manager persona has
  `org_role: "admin"` and `demo: true`, and `roles: ["user"]`.
- A demo token also says which persona it is: `demo_persona` (`owner`,
  `manager`, `staff`, or a key the product's client declares, such as
  `nurse`). It names a seat in the product's demo and grants nothing: the
  product reads that persona's role from its own rows, and `org_role` stays
  one of the four org roles.

## This server's own admin API

`/v1/admin/*` and `/v1/ssf/*` read none of these claims. They read the
account's row at every request (`src/admin/admin-scope.ts`):

- superadmin: `isSuperadmin: true` or the `superadmin` role: every tenant;
- company admin: `isAdmin`/`admin` role AND `companyId`: that company only;
- `admin` with no `companyId` and no superadmin signal: nothing (it used to be
  read as superadmin). After upgrading, give such an account
  `isSuperadmin: true` (or a `companyId`) in `users.metadata`;
  `npm run create-admin` now writes it.

A machine token passes with the `admin` scope only when its client was
provisioned by an operator: never a dynamically registered (`dcr_`) client,
never a token that came out of a token exchange.
