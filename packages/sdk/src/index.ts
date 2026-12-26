export interface IniteAuthUser {
  id: string
  did?: string
  email: string
  name?: string
}

export interface IniteAuthSession {
  user: IniteAuthUser
  accessToken: string
}

export interface IniteAuthOptions {
  /** OAuth client id registered with INITE. Required. */
  clientId: string
  /** Base URL of the IdP. Default: https://auth.inite.ai */
  baseUrl?: string
  /**
   * Where to persist the access token between page loads.
   * - 'memory' (default): forgotten on reload. Most secure against XSS.
   * - 'session': sessionStorage. Survives reload, dies with tab.
   * - 'local': localStorage. Survives tab close. Use only if the
   *   site has no third-party scripts.
   */
  storage?: 'memory' | 'session' | 'local'
  /** Override `fetch` for testing / SSR shims. */
  fetch?: typeof fetch
}

type Listener = (session: IniteAuthSession | null) => void

const STORAGE_KEY = 'inite.auth.session'

function getStorage(kind: IniteAuthOptions['storage']): Storage | null {
  if (typeof window === 'undefined') return null
  if (kind === 'session') return window.sessionStorage
  if (kind === 'local') return window.localStorage
  return null
}

/**
 * Headless auth client for the INITE Identity Provider.
 *
 * Wraps the same JSON endpoints the first-party frontend uses, with
 * `credentials: 'include'` so the IdP session cookie flows alongside
 * the JWT — either is sufficient depending on cross-origin setup.
 *
 * Subscribe with onAuthStateChange to keep UI in sync; the SDK
 * emits on login, logout, and (when storage is non-memory) on the
 * initial hydration from storage.
 */
export class IniteAuth {
  private readonly clientId: string
  private readonly baseUrl: string
  private readonly storage: Storage | null
  private readonly fetchImpl: typeof fetch
  private session: IniteAuthSession | null = null
  private readonly listeners = new Set<Listener>()

  constructor(opts: IniteAuthOptions) {
    if (!opts?.clientId) {
      throw new Error('IniteAuth: clientId is required')
    }
    this.clientId = opts.clientId
    this.baseUrl = (opts.baseUrl ?? 'https://auth.inite.ai').replace(/\/$/, '')
    this.storage = getStorage(opts.storage)
    this.fetchImpl = opts.fetch ?? (typeof window !== 'undefined' ? window.fetch.bind(window) : fetch)

    if (this.storage) {
      try {
        const raw = this.storage.getItem(STORAGE_KEY)
        if (raw) this.session = JSON.parse(raw) as IniteAuthSession
      } catch {
        /* ignored */
      }
    }
  }

  /** Current cached session (sync, no I/O). */
  getSessionSync(): IniteAuthSession | null {
    return this.session
  }

  /**
   * Fresh session check against the IdP. Resolves null if not signed
   * in. Useful for hydrating UI after a magic-link callback that
   * landed on a different tab.
   */
  async getSession(): Promise<IniteAuthSession | null> {
    const res = await this.fetchImpl(this.url('/v1/auth/session/me'), {
      credentials: 'include',
    })
    if (!res.ok) return null
    const data = (await res.json()) as {
      authenticated?: boolean
      access_token?: string
      user?: IniteAuthUser
    }
    if (!data?.authenticated || !data.access_token || !data.user) {
      this.setSession(null)
      return null
    }
    const session: IniteAuthSession = {
      user: data.user,
      accessToken: data.access_token,
    }
    this.setSession(session)
    return session
  }

  async loginWithPassword(input: {
    email: string
    password: string
  }): Promise<IniteAuthSession> {
    const data = await this.postJson<{
      access_token: string
      user: IniteAuthUser
      mfa_required?: boolean
    }>('/v1/auth/password/login', input)
    // An account with two-step sign-in is not signed in by its password
    // alone: the server answers `mfa_required` with no token, and the code is
    // asked for on the hosted sign-in page. Send that person there instead
    // of keeping a session that is not one.
    if (data.mfa_required || !data.access_token) {
      throw new Error(
        'IniteAuth: this account signs in with a second step; send the person to the hosted sign-in page',
      )
    }
    const session: IniteAuthSession = {
      user: data.user,
      accessToken: data.access_token,
    }
    this.setSession(session)
    return session
  }

  /**
   * Start a password sign-up. The server answers the same for every
   * address and signs nobody in: the person confirms the address from the
   * mail, then signs in. No session is returned or stored.
   */
  async registerWithPassword(input: {
    email: string
    password: string
    name?: string
  }): Promise<{ verification: 'pending' }> {
    await this.postJson<unknown>('/v1/auth/password/register', input)
    return { verification: 'pending' }
  }

  /**
   * Send a magic link to the given email. The link, when clicked,
   * lands the user back on the IdP, which then redirects to the
   * registered redirect_uri for clientId. There is no session
   * returned from this call — call getSession() later.
   */
  async sendMagicLink(input: { email: string }): Promise<void> {
    await this.postJson('/v1/auth/email/send-magic-link', {
      email: input.email,
      clientId: this.clientId,
    })
  }

  async logout(): Promise<void> {
    try {
      await this.fetchImpl(this.url('/v1/oauth/logout'), {
        method: 'GET',
        credentials: 'include',
      })
    } catch {
      /* best-effort */
    }
    this.setSession(null)
  }

  /**
   * Subscribe to auth-state changes. Returns an unsubscribe function.
   * Fires immediately with the current state so subscribers can
   * initialize without a separate read.
   */
  onAuthStateChange(listener: Listener): () => void {
    this.listeners.add(listener)
    queueMicrotask(() => listener(this.session))
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Build an authenticated fetch wrapper that injects the current
   * bearer token. Re-fetches on 401 once after refreshing the session
   * from the IdP cookie — handles the common case where the JWT has
   * expired but the session cookie is still valid.
   */
  async authedFetch(
    input: RequestInfo | URL,
    init: RequestInit = {},
  ): Promise<Response> {
    const exec = async (token: string | null) => {
      const headers = new Headers(init.headers)
      if (token) headers.set('Authorization', `Bearer ${token}`)
      return this.fetchImpl(input, {
        ...init,
        headers,
        credentials: init.credentials ?? 'include',
      })
    }

    const token = this.session?.accessToken ?? null
    let response = await exec(token)
    if (response.status === 401 && this.session) {
      const refreshed = await this.getSession().catch(() => null)
      if (refreshed) {
        response = await exec(refreshed.accessToken)
      }
    }
    return response
  }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    const res = await this.fetchImpl(this.url(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      // An RFC 9457 problem document; `message`/`error` are what older servers sent.
      const detail = await res.json().catch(() => ({})) as {
        detail?: string
        title?: string
        code?: string
        message?: string
        error?: string
      }
      const err = new Error(
        detail.detail ?? detail.message ?? detail.title ?? detail.error ?? `Request failed (${res.status})`,
      ) as Error & { status: number; body: unknown }
      err.status = res.status
      err.body = detail
      throw err
    }
    return (await res.json()) as T
  }

  private setSession(session: IniteAuthSession | null): void {
    this.session = session
    if (this.storage) {
      try {
        if (session) {
          this.storage.setItem(STORAGE_KEY, JSON.stringify(session))
        } else {
          this.storage.removeItem(STORAGE_KEY)
        }
      } catch {
        /* quota or privacy mode */
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(session)
      } catch {
        /* listener errors must not affect each other */
      }
    }
  }

  private url(path: string): string {
    return `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`
  }
}
