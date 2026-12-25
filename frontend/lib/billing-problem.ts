/**
 * An error body of INITE Billing, read in one place.
 *
 * Billing answers an error as an RFC 9457 problem document: `status`,
 * `title`, `detail`, `code`. Beside them it still sends NestJS's
 * `{ statusCode, message, error }`, where `message` is a string or a list of
 * strings, and it will stop: the old members are read here as a fallback and
 * nowhere else. (`./problem` reads this service's own API the same way.)
 */
export interface BillingProblem {
  /** The HTTP status, as the body states it. */
  status?: number
  /** Machine word: `not_found`, `validation_failed`, `INSUFFICIENT_CREDITS`, … */
  code?: string
  /** What to show a person: `detail`, else the old `message`, else `title`. */
  message: string | null
}

type Body = Record<string, unknown>

function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined
  if (!Array.isArray(value)) return undefined
  const lines = value.filter((line): line is string => typeof line === 'string' && line !== '')
  return lines.length ? lines.join('; ') : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

export function billingProblemOf(data: unknown): BillingProblem {
  const body: Body = typeof data === 'object' && data !== null ? (data as Body) : {}
  return {
    status: number(body.status) ?? number(body.statusCode),
    code: typeof body.code === 'string' && body.code ? body.code : undefined,
    message: text(body.detail) ?? text(body.message) ?? text(body.title) ?? null,
  }
}

/** The body of an axios error from `billing()`. */
export function billingProblemOfError(error: unknown): BillingProblem {
  const e = error as { response?: { data?: unknown } } | null
  return billingProblemOf(e?.response?.data)
}
