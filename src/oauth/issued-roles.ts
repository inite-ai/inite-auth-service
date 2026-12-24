import type { User } from '@prisma/client';
import { platformRoleClaim } from './platform-role-claim';
import { CUSTOM_ROLE_PREFIX } from '../rbac/reserved-roles';

/**
 * The words a resource server may read as "operates the platform". They are
 * issued in `roles` to INITE's own operators only (platform-role-claim.ts).
 */
export const PLATFORM_ROLE_NAMES: readonly string[] = ['admin', 'superadmin'];

const isPlatformRoleName = (role: string) => PLATFORM_ROLE_NAMES.includes(role.toLowerCase());

export interface IssuedRolesInput {
  user: Pick<User, 'metadata'>;
  /** The account's own roles (`users.metadata.roles`): `user`, `partner`, ... */
  accountRoles: readonly string[];
  /** The person's staff role in the org the token names, when it names one. */
  orgRole?: string | null;
}

/**
 * The `roles` claim of a person's token.
 *
 * It used to be the union of the account's roles and the person's role in
 * EVERY organisation they belong to, with nothing to say which organisation
 * a role came from. Anyone can own an organisation (a personal workspace is
 * made at sign-up) and be made `admin` of another by its owner, so a token
 * said `roles: ["admin"]` for a person who administers nothing but their own
 * tenant, and a resource server that read the array as a platform role let
 * them in.
 *
 * Now:
 *   1. An organisation role enters `roles` only for the organisation the
 *      token names (`org_id`), the same role `org_role` states. A role held
 *      somewhere else is not in this token at all.
 *   2. `admin` and `superadmin` are issued only to a platform operator, whose
 *      token also says `platform_role: "superadmin"`. For everyone else the
 *      org-scoped answer is `org_role` (with `org_id`), and only there.
 *
 *   3. An organisation's own role that carries a reserved name (a row older
 *      than rbac/reserved-roles.ts) is not in `roles` at all; `org_role`
 *      says it as `custom:<name>`.
 *
 * Resource servers: read `platform_role` for an operator and `org_role` +
 * `org_id` for a tenant's owner or admin (docs/ROLES-CLAIMS.md). `roles` is
 * kept for the account's own roles and for readers not yet moved.
 */
export function issuedRoles(input: IssuedRolesInput): string[] {
  const all = [
    ...input.accountRoles.filter((r): r is string => typeof r === 'string'),
    ...(input.orgRole && !input.orgRole.startsWith(CUSTOM_ROLE_PREFIX) ? [input.orgRole] : []),
  ];
  const operator = platformRoleClaim(input.user).platform_role === 'superadmin';
  const roles = [...new Set(operator ? all : all.filter((r) => !isPlatformRoleName(r)))];
  return roles.length > 0 ? roles : ['user'];
}
