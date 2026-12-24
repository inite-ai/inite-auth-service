import type { User } from '@prisma/client';
import { platformRoleClaim } from './platform-role-claim';

/**
 * Scopes that administer a tenant at a resource server, or open what only its
 * administrators may see. Mirrors the admin tail of BRAIN_SCOPES
 * (oauth-scopes.registry.ts): `brain:admin` (tenant administration),
 * `brain:read_pii` (personal data unmasked), `brain:erase`, `brain:forget`
 * and `brain:retention` (erasure and the retention window) and
 * `brain:tenants` (child tenants). A new scope of that kind is added here in
 * the same change that adds it to the registry.
 */
export const ADMIN_LEVEL_SCOPES: readonly string[] = [
  'brain:admin',
  'brain:read_pii',
  'brain:erase',
  'brain:forget',
  'brain:retention',
  'brain:tenants',
];

/** Membership roles that administer an organisation (rbac/permissions.ts). */
export const ORG_ADMIN_ROLES: readonly string[] = ['owner', 'admin'];

const ADMIN_LEVEL = new Set(ADMIN_LEVEL_SCOPES);

/**
 * `admin` is this server's own admin scope (AdminGuard reads it on a machine
 * token) and the bare word a resource server is most likely to read as "may
 * do everything". Owning an organisation does not earn it: in a person's
 * token it is issued to a platform operator only.
 */
export const PLATFORM_SCOPES: readonly string[] = ['admin'];

/**
 * Scopes that open this server's service doors (SCIM, the partner role door,
 * app organisations, storefront organisations, the metrics scrape). Each door admits a machine
 * token only, so a person's token never carries one, whoever they are.
 */
export const MACHINE_ONLY_SCOPES: readonly string[] = [
  'scim:read',
  'scim:write',
  'roles:partner',
  'orgs:manage',
  'customer-lane:orgs',
  'metrics:read',
];

const PLATFORM = new Set(PLATFORM_SCOPES);
const MACHINE_ONLY = new Set(MACHINE_ONLY_SCOPES);

export function isAdminLevelScope(scope: string): boolean {
  return ADMIN_LEVEL.has(scope);
}

/** Who a user token is for: the person, and their role in the token's org. */
export interface ScopeHolder {
  user: Pick<User, 'metadata'>;
  /** The person's role in the org the token names (`org_role`), if it names one. */
  orgRole?: string | null;
}

/** Whether this person administers the org the token is for, or the platform. */
export function holdsAdminScopes(holder: ScopeHolder): boolean {
  if (holder.orgRole && ORG_ADMIN_ROLES.includes(holder.orgRole)) return true;
  return platformRoleClaim(holder.user).platform_role === 'superadmin';
}

/**
 * The scope string a USER token may carry: admin-level scopes are per person,
 * not per client.
 *
 * A client's `allowedScopes` says what the client may ask for, and the same
 * list answered for every person who signed in through it: a first-party
 * client with `brain:admin` on its list (no consent screen) handed that scope
 * to anyone with an account. An {@link ADMIN_LEVEL_SCOPES} entry is now
 * issued only to an owner or admin of the organisation the token names, or
 * to a platform operator (platform-role-claim.ts). A member, a storefront
 * customer and a person whose token names no organisation get the rest of
 * what they asked for (RFC 6749 §3.3: the server may grant less; the token
 * response's `scope` says what was granted).
 *
 * A person's own personal workspace makes them its owner, so they keep
 * administering their own tenant. Owning a tenant is not operating the
 * platform: the bare `admin` scope ({@link PLATFORM_SCOPES}) goes to an
 * operator only, and a scope that opens one of this server's machine doors
 * ({@link MACHINE_ONLY_SCOPES}) to no person at all. Machine tokens (client_credentials) have
 * no person and stay bounded by the client's allow-list alone.
 */
export function userScope(scope: string | null | undefined, holder: ScopeHolder): string {
  const operator = platformRoleClaim(holder.user).platform_role === 'superadmin';
  const tenantAdmin = holdsAdminScopes(holder);
  return (scope ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .filter((s) => !MACHINE_ONLY.has(s))
    .filter((s) => operator || !PLATFORM.has(s))
    .filter((s) => tenantAdmin || !isAdminLevelScope(s))
    .join(' ');
}

/**
 * The same rule for RFC 8693 token exchange, read from the subject token's
 * own claims: a person's token (it carries `userId`) passes admin-level
 * scopes on only when it says the person administers its org (`org_role`) or
 * the platform (`platform_role`). A machine subject token is left as it is.
 */
export function exchangeableScopes(subject: Record<string, unknown>, scopes: string[]): string[] {
  if (typeof subject.userId !== 'string') return scopes;
  const operator = subject.platform_role === 'superadmin';
  const orgAdmin =
    typeof subject.org_role === 'string' && ORG_ADMIN_ROLES.includes(subject.org_role);
  return scopes
    .filter((s) => !MACHINE_ONLY.has(s))
    .filter((s) => operator || !PLATFORM.has(s))
    .filter((s) => operator || orgAdmin || !isAdminLevelScope(s));
}
