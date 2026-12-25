/**
 * An error body of the API, read in one place.
 *
 * The API answers an error as an RFC 9457 problem document: `status`,
 * `title`, `detail`, `code`, and `errors` for a validation failure
 * (/docs/problems). It used to answer `{ statusCode, message, error }`, and a
 * deployment may still send those beside the new members, or an older one
 * only those: they are read here as a fallback and nowhere else.
 */
export interface Problem {
  status?: number
  /** Machine code, snake_case. */
  code?: string
  title?: string
  /** What to show a person. */
  detail?: string
  /** Names of the fields a validation failure is about. */
  fields: string[]
}

type Body = Record<string, unknown>

function text(value: unknown): string | undefined {
  if (typeof value === 'string' && value) return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

/** Words the old `error` member used where `code` now says something else. */
const OLD_WORDS: Record<string, string> = { email_not_verified: 'email_unverified' }

function oldCode(body: Body): string | undefined {
  const word = text(body.error)
  // The old member was a status phrase ("Bad Request") where it was not a code.
  if (!word || /[A-Z ]/.test(word)) return undefined
  return OLD_WORDS[word] ?? word
}

export function problemOf(data: unknown): Problem {
  const body: Body = typeof data === 'object' && data !== null ? (data as Body) : {}
  const status = typeof body.status === 'number' ? body.status : body.statusCode
  const errors = Array.isArray(body.errors) ? body.errors : []
  return {
    status: typeof status === 'number' ? status : undefined,
    code: text(body.code) ?? oldCode(body),
    title: text(body.title),
    detail: text(body.detail) ?? text(body.message) ?? text(body.error_description),
    fields: errors
      .map((e) => (e as { field?: unknown } | null)?.field)
      .filter((f): f is string => typeof f === 'string'),
  }
}

/** The body of an axios error or of an error thrown by a fetch wrapper. */
export function problemOfError(error: unknown): Problem {
  const e = error as { response?: { data?: unknown }; body?: unknown } | null
  return problemOf(e?.response?.data ?? e?.body)
}

/**
 * Components written before problem documents show `data.message`. Until
 * each reads `problemOf`, the client fills that member in from `detail` when
 * the server no longer sends it, so one place decides what is shown.
 */
export function withShownMessage(data: unknown): void {
  if (typeof data !== 'object' || data === null) return
  const body = data as Body
  const { detail, title } = problemOf(body)
  if (body.message === undefined && (detail ?? title)) body.message = detail ?? title
}
