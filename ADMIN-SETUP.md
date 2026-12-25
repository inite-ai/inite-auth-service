# Admin Setup Guide

## Creating Admin User

Run the script inside the running container. There is no default password:
`ADMIN_PASSWORD` (12+ characters) is required, and `ADMIN_EMAIL` defaults to
`admin@example.com`. `exec` does not forward your shell's variables, so pass
them with `-e`:

```bash
export ADMIN_PASSWORD="$(openssl rand -base64 24)"
docker exec -e ADMIN_PASSWORD -e ADMIN_EMAIL=your@email.com -e ADMIN_NAME="Your Name" \
  inite-auth-service npm run create-admin
```

Change the password after the first sign-in.

The account is created with the `superadmin` role.

## Superadmins

`superadmin` is a role on the account (`users.metadata.roles`). Give it in
**Admin → Users → Edit → Roles**. The users list shows what each admin is:
a superadmin, the admin of one company, or an admin with no access (`admin`
with no `companyId`).

The last account that holds the role and can use it (verified e-mail, not
disabled) cannot be demoted, marked unverified, disabled or deleted through
the admin API: the answer is 409 until another such account holds the role.

When nobody can reach the console, use the CLI in the image:

```bash
docker exec inite-auth-service node dist/cli/scripts/superadmin.js list
# the id and the email must name the same verified account; dry run without --apply
docker exec inite-auth-service node dist/cli/scripts/superadmin.js grant --id <uuid> --email <address> --apply
docker exec inite-auth-service node dist/cli/scripts/superadmin.js check   # exit 1 while nobody can use the role
```

`list` and `check` only read. `grant` writes the `roles` key of one account
and a `user.superadmin_granted` row in the audit log; it never creates an
account.

Nothing else makes a superadmin. `users.metadata.isSuperadmin` used to, and is
no longer read: migrations `0046` and `0047` gave the role to every account
that had only the flag. An admin with neither the role nor a company
(`metadata.companyId`) has no access: the console says so, the users list
marks the account, and its tokens carry no `platform_role`.

The production deploy runs `check --quiet` after the migration and stops
before starting the new build when admins exist and nobody can use the role;
the running release keeps serving.

### Before upgrading to the release that stops reading `isSuperadmin`

Nothing has to be done by hand: the migrations give the role to every account
that relied on the flag, and they run before the new build starts. To see the
list first, run this against the database (it only reads):

```sql
WITH a AS (
  SELECT id, email, "emailVerified" AS verified, "disabledAt" IS NOT NULL AS disabled,
         metadata -> 'roles' AS roles,
         CASE WHEN jsonb_typeof(metadata -> 'companyId') = 'string'
              THEN nullif(metadata ->> 'companyId', '') END AS company,
         (metadata -> 'isSuperadmin' = 'true'::jsonb) IS TRUE AS flag,
         (jsonb_typeof(metadata -> 'roles') = 'array'
           AND jsonb_exists(metadata -> 'roles', 'superadmin')) IS TRUE AS role,
         (metadata -> 'isAdmin' = 'true'::jsonb
           OR (jsonb_typeof(metadata -> 'roles') = 'array'
               AND jsonb_exists(metadata -> 'roles', 'admin'))) IS TRUE AS admin_mark
    FROM users
   WHERE jsonb_typeof(metadata) = 'object'
)
SELECT id, email, verified, disabled, roles, company,
       CASE WHEN role OR flag THEN 'superadmin'
            WHEN admin_mark AND company IS NOT NULL THEN 'company admin'
            ELSE 'no access' END AS today,
       CASE WHEN role THEN 'superadmin'
            WHEN admin_mark AND company IS NOT NULL THEN 'company admin'
            ELSE 'no access' END AS without_the_migration,
       flag AND NOT role AS relies_on_the_flag,
       role AND verified AND NOT disabled AS counts_for_the_deploy_check
  FROM a
 WHERE role OR flag OR admin_mark
 ORDER BY relies_on_the_flag DESC, today, email;
```

- `relies_on_the_flag = true`: a superadmin today by the flag alone. The
  migration gives these accounts the role; without it they would lose the
  console and `platform_role`. After the upgrade this column is `false` for
  every row.
- `today = 'no access'`: marked `admin` with no company. Nothing changes for
  these; they have had no access since `admin` alone stopped opening the
  console.
- At least one row must have `counts_for_the_deploy_check = true` once the
  migration has run (rows with `relies_on_the_flag` become such rows if they
  are verified and not disabled). If none would, grant the role with
  `superadmin.js grant` before deploying: the deploy refuses to start the new
  build otherwise.

Tokens: access tokens already issued live out their lifetime unchanged. The
`platform_role` claim keeps its shape. An operator who had only the flag now
also has `superadmin` in the `roles` claim of new tokens, as every other
operator already did. Machine clients are not affected: a machine is an
operator by its client's `machineOperator` mark, never by a user's metadata.

---

## Admin API Endpoints

All endpoints require JWT authentication as a platform superadmin (the `superadmin` role in `users.metadata.roles`); a company admin (`admin` + `companyId`) reaches only its tenant's organizations, API keys, SAML connections, SSF streams and audit log. `admin` alone, with no `companyId`, opens nothing. See [docs/ROLES-CLAIMS.md](docs/ROLES-CLAIMS.md).

### Dashboard Stats
```bash
GET /v1/admin/stats
```

### Users Management
```bash
# List all users
GET /v1/admin/users?page=1&limit=50

# Get user details
GET /v1/admin/users/:userId

# Update user roles
PUT /v1/admin/users/:userId/roles
Body: { "roles": ["user", "admin"] }

# Delete user
DELETE /v1/admin/users/:userId
```

### OAuth Clients Management
```bash
# List all OAuth clients
GET /v1/admin/oauth-clients

# Get client details
GET /v1/admin/oauth-clients/:clientId

# Create new client — the secret is generated server-side and returned once
POST /v1/admin/oauth-clients
Body: {
  "name": "My App",
  "clientId": "my-app",
  "redirectUris": ["https://myapp.com/callback"],
  "allowedScopes": ["openid", "profile", "email"]
}

# Update client
PUT /v1/admin/oauth-clients/:clientId
Body: {
  "name": "Updated Name",
  "redirectUris": ["https://newurl.com/callback"],
  "active": true
}

# Delete client
DELETE /v1/admin/oauth-clients/:clientId

# Suspend a client for everyone (platform operator; see SECURITY.md).
# The client is named in the body: a metadata-document client's id is a URL.
POST /v1/admin/oauth-clients/suspend
Body: { "clientId": "my-app", "reason": "why" }

# Lift the suspension
POST /v1/admin/oauth-clients/resume
Body: { "clientId": "my-app", "reason": "why" }
```

---

## Example: Create Admin with curl

```bash
# Login as admin
curl -X POST https://auth.inite.ai/v1/auth/password/login \
  -H "Content-Type: application/json" \
  -d '{
    "email": "your@email.com",
    "password": "<ADMIN_PASSWORD>"
  }'

# Save the access_token from response

# Get stats
curl https://auth.inite.ai/v1/admin/stats \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN"
```

---

## Security Notes

1. **Change the bootstrap password** after the first sign-in
2. Admin role is stored in `user.metadata.roles` array
3. Admin flag is also set in `user.metadata.isAdmin`
4. Platform routes use `SuperadminGuard`: the superadmin signal is the `superadmin` role in `user.metadata.roles`, read from the database, never from a token or an organisation membership
5. OAuth client secrets are **never exposed** in API responses

---

## Frontend Admin Panel (Coming Soon)

A full admin dashboard will be available at:
- **URL**: `https://auth.inite.ai/admin`
- **Features**:
  - User management
  - OAuth client management
  - Analytics dashboard
  - Audit logs

For now, use the API endpoints directly or build your own admin UI.





