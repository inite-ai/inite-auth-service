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

`users.metadata.isSuperadmin: true` also makes a superadmin, for now. It is
not shown or edited in the console, and it outlives a change of roles, so it
is being retired: migration `0046` gave the role to every account that had
only the flag, `list` names any that appeared since ("superadmin by the
isSuperadmin flag only"), and a later release stops reading the flag.

---

## Admin API Endpoints

All endpoints require JWT authentication as a platform superadmin (`users.metadata.isSuperadmin: true` or the `superadmin` role); a company admin (`admin` + `companyId`) reaches only its tenant's organizations, API keys, SAML connections, SSF streams and audit log. `admin` alone, with no `companyId`, opens nothing. See [docs/ROLES-CLAIMS.md](docs/ROLES-CLAIMS.md).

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
4. Platform routes use `SuperadminGuard`: the superadmin signal is `user.metadata.isSuperadmin` (or the `superadmin` role), read from the database, never from a token or an organisation membership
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





