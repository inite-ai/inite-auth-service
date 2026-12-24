/**
 * The bridge between the API client and the "confirm it's you" prompt.
 *
 * A change to credentials is refused with 401 `insufficient_user_authentication`
 * and `max_age` when the sign-in is not recent (RFC 9470). The API client
 * (lib/api.ts) then asks here for a confirmation; the prompt mounted in
 * Providers answers, and the client repeats the request. Several refused
 * requests share one prompt.
 */
type Prompt = () => Promise<boolean>

let prompt: Prompt | null = null
let pending: Promise<boolean> | null = null

/** Registered by the mounted prompt; returns the function that unregisters it. */
export function setReauthPrompt(next: Prompt): () => void {
  prompt = next
  return () => {
    if (prompt === next) prompt = null
  }
}

/** Resolves true once the person confirmed, false when they declined or no prompt is mounted. */
export function requestReauth(): Promise<boolean> {
  if (!prompt) return Promise.resolve(false)
  pending ??= prompt().finally(() => {
    pending = null
  })
  return pending
}

/** The server's "sign in again or confirm" answer, as opposed to an acr step-up or an expired session. */
export function isReauthRequired(status: number | undefined, data: unknown): boolean {
  const body = data as { error?: unknown; max_age?: unknown } | null | undefined
  return (
    status === 401 &&
    body?.error === 'insufficient_user_authentication' &&
    typeof body.max_age === 'number'
  )
}
