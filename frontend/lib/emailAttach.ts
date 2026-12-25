/**
 * The step an account without an e-mail address passes before it can sign in
 * to a product (src/auth/email-required.ts on the server): asking whether it
 * applies, sending the address, and remembering where the person was going
 * so the page the mailed link opens can take them on.
 */

export interface AttachStatus {
  /** The server holds this account until it adds and verifies an address. */
  required: boolean
  /** The address a link was last sent to, when one is waiting. */
  pendingEmail: string | null
}

const PATH = '/v1/auth/identity/email/attach'
const RETURN_KEY = 'inite.attach.return'
/** The remembered request is good for as long as the link is. */
const RETURN_TTL_MS = 24 * 60 * 60 * 1000

/** Null when the answer cannot be read: the caller then goes on as before and the server decides. */
export async function attachStatus(accessToken: string): Promise<AttachStatus | null> {
  try {
    const response = await fetch(PATH, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      credentials: 'include',
    })
    if (!response.ok) return null
    const data = (await response.json()) as { required?: unknown; pending_email?: unknown }
    return {
      required: data.required === true,
      pendingEmail: typeof data.pending_email === 'string' ? data.pending_email : null,
    }
  } catch {
    return null
  }
}

/** A refusal the form shows: the server's code and message, as an axios-shaped error the challenge hook reads. */
export class AttachError extends Error {
  constructor(
    readonly status: number,
    readonly body: { error?: unknown; message?: unknown },
  ) {
    super(typeof body.message === 'string' ? body.message : 'request failed')
  }
}

export async function requestAttach(
  accessToken: string,
  email: string,
  headers: Record<string, string>,
): Promise<void> {
  const response = await fetch(PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, ...headers },
    credentials: 'include',
    body: JSON.stringify({ email }),
  })
  if (!response.ok) throw new AttachError(response.status, await response.json().catch(() => ({})))
}

/** Remember the query of the sign-in request this step interrupted (empty outside one). */
export function rememberAttachReturn(search: string): void {
  try {
    window.localStorage.setItem(RETURN_KEY, JSON.stringify({ search, at: Date.now() }))
  } catch {
    /* storage is off: the tab that asked still continues by itself */
  }
}

/** Where to go once the address is confirmed: back into the sign-in request, or the account page. */
export function attachReturnHref(): string {
  try {
    const raw = window.localStorage.getItem(RETURN_KEY)
    window.localStorage.removeItem(RETURN_KEY)
    const saved = raw ? (JSON.parse(raw) as { search?: unknown; at?: unknown }) : null
    const fresh = typeof saved?.at === 'number' && Date.now() - saved.at < RETURN_TTL_MS
    // Only ever a query on this site's own /login: never a URL from storage.
    if (fresh && typeof saved?.search === 'string' && saved.search.startsWith('?client_id=')) {
      return `/login${saved.search}`
    }
  } catch {
    /* fall through */
  }
  return '/account'
}
