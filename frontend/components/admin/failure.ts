/**
 * What an admin action's failure toast says: what was being done, and the
 * server's own reason. "Failed to delete client" alone leaves the operator
 * guessing between a lost session, a refused rule and a restart in progress.
 */
export function failure(what: string, error: unknown): string {
  return `${what}: ${reasonOf(error)}`
}

interface Refused {
  response?: { status?: number; data?: unknown }
}

function text(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.filter((v) => typeof v === 'string').join('; ') || undefined
  return typeof value === 'string' && value.trim() ? value : undefined
}

export function reasonOf(error: unknown): string {
  const response = (error as Refused | null | undefined)?.response
  if (!response) return 'the service did not answer. Check the connection and try again'
  const data = (typeof response.data === 'object' && response.data !== null ? response.data : {}) as Record<string, unknown>
  const said = text(data.detail) ?? text(data.message) ?? text(data.error_description)
  if (said) return said
  if (response.status === 429) return 'too many requests. Wait a minute and try again'
  if (response.status !== undefined && response.status >= 500) return `the service is not answering (HTTP ${response.status}). Try again in a moment`
  return `HTTP ${response.status ?? 'error'}`
}
