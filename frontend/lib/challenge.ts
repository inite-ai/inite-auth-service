/**
 * The human-verification challenge (Cloudflare Turnstile) of the hosted
 * sign-up and sign-in forms: its configuration, read from the API at runtime,
 * and the loading of Cloudflare's script. Nothing here is a build variable:
 * an operator switches the challenge on and off in the admin panel, and the
 * page asks `GET /v1/auth/challenge` what applies now.
 */

/** Which forms the server asks a solved challenge from. */
export type ChallengeScope = 'signup' | 'signin'

export interface ChallengeConfig {
  enabled: boolean
  siteKey?: string
  protects?: ChallengeScope[]
}

/** The header a solved token travels in (src/common/challenge/challenge.guard.ts). */
export const CHALLENGE_HEADER = 'X-Turnstile-Token'

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
const OFF: ChallengeConfig = { enabled: false }

export interface TurnstileApi {
  render(el: HTMLElement, options: Record<string, unknown>): string
  reset(id: string): void
  remove(id: string): void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let config: Promise<ChallengeConfig> | null = null
let script: Promise<TurnstileApi> | null = null

/**
 * What the server asks for now. Asked once per page load. When the answer
 * cannot be read the forms behave as with the challenge off: the server
 * still decides, and its refusal is shown.
 */
export function challengeConfig(): Promise<ChallengeConfig> {
  config ??= fetch('/v1/auth/challenge', { headers: { Accept: 'application/json' } })
    .then((res) => (res.ok ? (res.json() as Promise<ChallengeConfig>) : OFF))
    .catch(() => OFF)
  return config
}

/** Cloudflare's script, added to the page the first time a form needs it and never otherwise. */
export function loadTurnstile(): Promise<TurnstileApi> {
  script ??= new Promise<TurnstileApi>((resolve, reject) => {
    if (window.turnstile) return resolve(window.turnstile)
    const el = document.createElement('script')
    el.src = SCRIPT_SRC
    el.async = true
    el.defer = true
    el.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile missing'))
    el.onerror = () => {
      // Let a later form try again rather than keep a failed load.
      script = null
      el.remove()
      reject(new Error('turnstile blocked'))
    }
    document.head.appendChild(el)
  })
  return script
}

/** The server's refusal for a challenge, from an axios error or a thrown fetch error. */
export function challengeErrorCode(error: unknown): 'challenge_failed' | 'challenge_unavailable' | null {
  const e = error as { response?: { data?: { error?: unknown } }; body?: { error?: unknown } } | null
  const code = e?.response?.data?.error ?? e?.body?.error
  return code === 'challenge_failed' || code === 'challenge_unavailable' ? code : null
}
