import { SYSTEM_ROLE_PERMISSIONS } from './permissions';

/**
 * Role names an organisation may not give to a role of its own.
 *
 * A custom role's slug is put in a token (`org_role`, and `roles` for readers
 * not yet moved), so a name that means something outside the organisation
 * must not be one its owner can choose:
 *  - the platform names (`admin`, `superadmin`: oauth/issued-roles.ts,
 *    auth/guards/admin.guard.ts) and their near spellings;
 *  - the account roles (`user`, the default of `roles`; `partner`, given
 *    only through the machine door: service-roles/partner-role.ts);
 *  - words a product is likely to read as "works for the platform"
 *    (`staff`, `operator`, `support`, `moderator`, `root`, `system`,
 *    `service`), and anything that starts with `platform` or `inite`.
 * The system roles (permissions.ts) are refused by their own rule.
 */
export const RESERVED_ROLE_NAMES: readonly string[] = [
  'admin',
  'administrator',
  'superadmin',
  'super-admin',
  'super_admin',
  'sysadmin',
  'root',
  'system',
  'service',
  'user',
  'partner',
  'staff',
  'operator',
  'support',
  'moderator',
];

const RESERVED_PREFIXES: readonly string[] = ['platform', 'inite'];
const RESERVED = new Set(RESERVED_ROLE_NAMES);

/** Whether a custom role may not carry this name. Case is ignored. */
export function isReservedRoleName(slug: string): boolean {
  const s = slug.toLowerCase();
  return RESERVED.has(s) || RESERVED_PREFIXES.some((p) => s.startsWith(p));
}

const isSystemRole = (slug: string) =>
  Object.prototype.hasOwnProperty.call(SYSTEM_ROLE_PERMISSIONS, slug);

/** The prefix a reserved name gets when a row made before the rule still holds it. */
export const CUSTOM_ROLE_PREFIX = 'custom:';

/**
 * A membership's role as a token states it. A system role is itself. A
 * custom role is its slug, unless the slug is a reserved name (a row older
 * than the rule): then it is said as `custom:<slug>`, which no reader
 * takes for the reserved word.
 */
export function claimedOrgRole(role: string): string {
  if (isSystemRole(role) || !isReservedRoleName(role)) return role;
  return `${CUSTOM_ROLE_PREFIX}${role}`;
}
