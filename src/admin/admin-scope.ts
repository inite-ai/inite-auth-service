/**
 * Resolve the tenant scope an admin operator is allowed to read.
 *
 * Two admin tiers, distinguished by JWT metadata:
 *
 *   - **Superadmin**: `metadata.roles` includes `"superadmin"`, OR
 *     `metadata.isSuperadmin === true`. Sees all tenants. This is the one
 *     platform signal: nothing else in this file ever resolves to it.
 *   - **Scoped admin**: regular admin (`metadata.isAdmin` or
 *     `metadata.roles: ["admin"]`) with `metadata.companyId` set. Only
 *     sees that company.
 *   - **Neither**: `admin` with no `companyId` is no scope at all. It used
 *     to be read as superadmin "for back-compat", which made the word for a
 *     company's admin the word for the platform's operator.
 *
 * Returning `{ companyId: undefined }` means "no filter" (superadmin).
 * Returning `{ companyId: string }` means scoped admin.
 * Returning `null` means the operator has no admin claim at all — caller
 * should 403; in practice AdminGuard already blocks that path.
 *
 * Why a separate helper: every admin read that touches tenant-scoped
 * tables (audit log, refresh tokens, authz codes) needs the same
 * scoping logic. Centralising it stops the next endpoint from being
 * the one that leaks cross-tenant.
 */
export type AdminScope =
  | { kind: 'superadmin' }
  | { kind: 'scoped'; companyId: string };

/**
 * Loose shape of the authenticated principal (JWT `req.user`) that scope
 * resolution reads. Kept permissive — both the `user` and `machine` token
 * variants (and test fixtures) satisfy it — so every field is optional.
 */
export interface AdminScopePrincipal {
  kind?: string;
  scope?: unknown;
  companyId?: string | null;
  metadata?: Record<string, unknown> | null;
  /** Machine only: the token's client registered itself (RFC 7591). */
  dynamicClient?: boolean;
  /** Machine only: the token came out of a token exchange (it has `act`). */
  delegated?: boolean;
  /** Machine only: set by AdminGuard once the client row proved a marked operator. */
  operatorClient?: { companyId: string | null } | null;
}

export function resolveAdminScope(
  user: AdminScopePrincipal | null | undefined,
): AdminScope | null {
  if (user?.kind === 'machine') {
    return resolveMachineScope(user);
  }
  return resolveUserScope(user);
}

/**
 * A machine resolves to a scope only after AdminGuard has read its client
 * row and found a marked machine operator (machine-operator.ts): the guard
 * stamps `operatorClient` on the principal. The tenant comes from that row,
 * never from the token. A scope string alone, `admin` included, resolves to
 * nothing.
 */
function resolveMachineScope(user: AdminScopePrincipal): AdminScope | null {
  const verified = user.operatorClient;
  if (!verified || user.dynamicClient === true || user.delegated === true) return null;
  if (typeof verified.companyId === 'string' && verified.companyId.length > 0) {
    return { kind: 'scoped', companyId: verified.companyId };
  }
  return { kind: 'superadmin' };
}

function resolveUserScope(
  user: AdminScopePrincipal | null | undefined,
): AdminScope | null {
  const metadata: Record<string, unknown> = user?.metadata ?? {};
  const roles: string[] = Array.isArray(metadata.roles) ? metadata.roles : [];

  const isSuperadmin =
    metadata.isSuperadmin === true || roles.includes('superadmin');
  if (isSuperadmin) return { kind: 'superadmin' };

  const isAdmin = metadata.isAdmin === true || roles.includes('admin');
  if (!isAdmin) return null;

  if (typeof metadata.companyId === 'string' && metadata.companyId.length > 0) {
    return { kind: 'scoped', companyId: metadata.companyId };
  }

  // Fail closed: an admin of nothing in particular is not the platform's.
  return null;
}

export const SUPERADMIN_ROLE = 'superadmin';

/** Whether the account carries the role itself, whatever else implies it. */
export function hasSuperadminRole(metadata: Record<string, unknown> | null | undefined): boolean {
  return Array.isArray(metadata?.roles) && metadata.roles.includes(SUPERADMIN_ROLE);
}

/**
 * What an account's metadata makes it in the console, for operators to see:
 *   superadmin          the explicit role
 *   superadmin_by_flag  a superadmin by `isSuperadmin` alone, without the role
 *   company             admin of one company
 *   unscoped            marked an admin, but with no scope: no access
 *   null                not an admin
 */
export type AdminTier = 'superadmin' | 'superadmin_by_flag' | 'company' | 'unscoped';

export function adminTier(metadata: Record<string, unknown> | null | undefined): AdminTier | null {
  const scope = resolveUserScope({ metadata });
  if (scope?.kind === 'scoped') return 'company';
  if (scope) return hasSuperadminRole(metadata) ? 'superadmin' : 'superadmin_by_flag';
  const marked =
    metadata?.isAdmin === true ||
    (Array.isArray(metadata?.roles) && metadata.roles.includes('admin'));
  return marked ? 'unscoped' : null;
}

/**
 * Apply scope to a Prisma where-clause builder. Mutates `where` in
 * place when the operator is scoped; no-op for superadmin.
 *
 * Use this anywhere a list endpoint reads tenant-keyed rows. Forgetting
 * to call this is exactly the cross-tenant leak the audit warned about.
 */
export function applyScopeFilter(
  scope: AdminScope,
  where: Record<string, unknown>,
): void {
  if (scope.kind === 'scoped') {
    where.companyId = scope.companyId;
  }
}
