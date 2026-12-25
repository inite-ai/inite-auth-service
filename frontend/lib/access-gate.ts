/**
 * The gate over lib/access-policy.ts, without Next: lib/access.ts binds it to
 * the request, and test/frontend-access-matrix.spec.ts drives it as it is.
 *
 * The caller is found the way the pages find it in the browser: the session
 * cookie the API set is shown to GET /v1/auth/session/me, and the account it
 * names is read from GET /v1/auth/identity/me.
 */
import { may, roleOf, type Action, type Role, type Section } from './access-policy'

export type DenialCode = 'not_authenticated' | 'insufficient_role'

/** Why a caller was refused. */
export class AccessDenied extends Error {
  constructor(
    readonly code: DenialCode,
    readonly section: Section,
    readonly action: Action,
  ) {
    super(code)
    this.name = 'AccessDenied'
  }
}

/** A signed-in caller; null when nobody is signed in. */
export interface Caller {
  role: Role
}

export interface AccessScope extends Caller {
  /** For a link or a button beside the section: is that one open to this caller too? */
  may(section: Section, action?: Action): boolean
}

interface AccessOptions {
  resolve(): Promise<Caller | null>
  /** `redirect` of next/navigation: it does not return. */
  redirect(path: string): never
}

export function createAccess({ resolve, redirect }: AccessOptions) {
  /** Throws AccessDenied; the one decision every gate makes. */
  async function requireSection(section: Section, action: Action = 'read'): Promise<AccessScope> {
    const who = await resolve()
    if (!who) throw new AccessDenied('not_authenticated', section, action)
    if (!may(section, who.role, action)) throw new AccessDenied('insufficient_role', section, action)
    return { role: who.role, may: (other, otherAction = 'read') => may(other, who.role, otherAction) }
  }

  /**
   * A page's first statement. No session goes to the sign-in; a role without
   * the section goes to the person's own account.
   */
  async function page(section: Section): Promise<AccessScope> {
    try {
      return await requireSection(section, 'read')
    } catch (error) {
      if (!(error instanceof AccessDenied)) throw error
      return redirect(error.code === 'not_authenticated' ? '/login' : '/account')
    }
  }

  return { requireSection, page }
}

type Fetch = (url: string, init: { headers: Record<string, string>; cache: 'no-store'; signal: AbortSignal }) => Promise<Response>

/**
 * Who the request's cookies sign in, asked of the API. null: nobody. An API
 * that does not answer is an error, not "signed out": the page fails and
 * nobody is sent to sign in again over a restart.
 */
export async function sessionCaller(api: string, cookie: string | null | undefined, fetcher: Fetch = fetch): Promise<Caller | null> {
  if (!cookie) return null
  const ask = (path: string, headers: Record<string, string>) =>
    fetcher(`${api}${path}`, { headers, cache: 'no-store', signal: AbortSignal.timeout(5000) })

  const session = await ask('/v1/auth/session/me', { cookie })
  if (!session.ok) throw new Error(`access: the session was not read (${session.status})`)
  const held = (await session.json()) as { authenticated?: boolean; access_token?: string }
  if (held.authenticated !== true || !held.access_token) return null

  const me = await ask('/v1/auth/identity/me', { authorization: `Bearer ${held.access_token}` })
  if (me.status === 401 || me.status === 403) return null
  if (!me.ok) throw new Error(`access: the account was not read (${me.status})`)
  const account = (await me.json()) as { metadata?: unknown }
  return { role: roleOf(account.metadata) }
}
