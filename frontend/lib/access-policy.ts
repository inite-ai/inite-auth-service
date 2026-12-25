/**
 * Who may open what in this UI: the one statement (the INITE family's access
 * model). The menu, the page gates (lib/access.ts) and the matrix test
 * (test/frontend-access-matrix.spec.ts) read it; nothing else lists a role.
 *
 * Two roles, both of a signed-in person:
 *
 *   operator  the platform's superadmin: opens the admin console
 *   account   anyone else with an account: opens their own account
 *
 * A visitor with no session has no role and opens nothing here; a role or a
 * section this file does not list is refused.
 *
 * The API holds its own rule on every admin endpoint (AdminGuard,
 * SuperadminGuard, with the passkey step-up); this file decides only which
 * page the UI serves and which link it draws. Pure: a client component and a
 * unit test import it.
 */

export const ROLES = ['operator', 'account'] as const
export type Role = (typeof ROLES)[number]

export type Action = 'read' | 'write'

interface SectionRule {
  read: readonly Role[]
  /** Default: the same as `read`. */
  write?: readonly Role[]
}

export const policy = {
  roles: ROLES,
  sections: {
    /** /admin: users, OAuth clients, organisations, keys, audit, settings. */
    console: { read: ['operator'] },
    /** /account: the signed-in person's own profile, security and wallet. */
    account: { read: ['operator', 'account'] },
  },
} as const satisfies { roles: readonly Role[]; sections: Record<string, SectionRule> }

export type Section = keyof typeof policy.sections
export const SECTIONS = Object.keys(policy.sections) as Section[]

/** May this role do this to this section? False for no role and for anything the policy does not list. */
export function may(section: Section, role: Role | null | undefined, action: Action = 'read'): boolean {
  if (!role || !ROLES.includes(role)) return false
  if (!Object.prototype.hasOwnProperty.call(policy.sections, section)) return false
  const rule: SectionRule = policy.sections[section]
  return (action === 'write' ? (rule.write ?? rule.read) : rule.read).includes(role)
}

/** The sections a role may open, in the policy's order: what the menu draws. */
export function sectionsFor(role: Role | null | undefined, action: Action = 'read'): Section[] {
  return SECTIONS.filter((section) => may(section, role, action))
}

/**
 * The role of a signed-in account, from the metadata the API shows an account
 * about itself (GET /v1/auth/identity/me). The operator is the API's
 * superadmin scope (src/admin/admin-scope.ts): the explicit role, or the
 * flag. An admin of one company is not the platform's operator.
 */
export function roleOf(metadata: unknown): Role {
  const m = metadata && typeof metadata === 'object' ? (metadata as { isSuperadmin?: unknown; roles?: unknown }) : {}
  const roles: unknown[] = Array.isArray(m.roles) ? m.roles : []
  return m.isSuperadmin === true || roles.includes('superadmin') ? 'operator' : 'account'
}

export interface MatrixCase {
  /** null: a visitor with no session. */
  role: Role | null
  section: Section
  action: Action
  /** What the policy answers. */
  allowed: boolean
}

/** Every role, and a visitor with no session, by every section by read and write. */
export function accessMatrix(): MatrixCase[] {
  const out: MatrixCase[] = []
  for (const role of [...ROLES, null]) {
    for (const section of SECTIONS) {
      for (const action of ['read', 'write'] as const) {
        out.push({ role, section, action, allowed: may(section, role, action) })
      }
    }
  }
  return out
}

export function matrixTitle(c: MatrixCase): string {
  return `${c.role ?? 'a visitor with no session'} ${c.allowed ? 'may' : 'may not'} ${c.action} ${c.section}`
}
