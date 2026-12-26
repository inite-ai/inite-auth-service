/**
 * A refusal of the API, said to a person in the language of the page.
 *
 * The server answers a problem document (lib/problem.ts): a closed set of
 * `code`s and an English `detail`. A page shows neither as it came: each code
 * has a sentence in every dictionary (lib/i18n/problem/) that says what
 * happened and what to do next. The API client fills `message` from here
 * (lib/api.ts), so a component that shows `response.data.message` shows it.
 *
 * No browser is needed, so the repository's test runner holds it
 * (test/frontend-problem-text.spec.ts).
 */
import { BRAND } from './brand'
import { currentLocale, translate, type LocaleCode, type Translate } from './i18n/current'
import type { TKey } from './i18n/dictionary'
import { enProblem } from './i18n/problem/en'
import { problemOf, type Problem } from './problem'

type ProblemKey = keyof typeof enProblem

/**
 * Codes that name a kind of refusal, not the refusal: `detail` says which.
 * Where the page is in English the server's own sentence is shown for these.
 */
const BROAD = new Set(['invalid_request', 'forbidden', 'not_found', 'conflict', 'gone', 'unprocessable'])

/** The code of a status, for an answer that carries no problem document (a proxy's 502 page). */
const BY_STATUS: Record<number, string> = {
  400: 'invalid_request',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  410: 'gone',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  422: 'unprocessable',
  429: 'rate_limited',
  500: 'internal',
  502: 'bad_gateway',
  503: 'unavailable',
  504: 'timeout',
}

/**
 * Sentences of the server that say more than their code does, and the entry
 * that says the same in every language. A sentence the server rewords falls
 * back to its code's entry.
 */
const DETAILS: Record<string, ProblemKey> = {
  'Too many incorrect attempts. Request a new code.': 'problem.detail.codeAttempts',
  'Current password is incorrect': 'problem.detail.password',
  'Invalid password': 'problem.detail.password',
  'Password must be at least 8 characters long': 'problem.detail.passwordRules',
  'Password must contain at least one uppercase letter': 'problem.detail.passwordRules',
  'Password must contain at least one number': 'problem.detail.passwordRules',
  'Invalid 2FA code': 'problem.detail.totp',
  'Invalid verification code': 'problem.detail.totp',
  'This sign-in is no longer waiting for a code. Sign in again.': 'problem.detail.secondStepGone',
  'Two-factor is not set up on this account': 'problem.detail.totpNotSetUp',
  '2FA is not enabled for this user': 'problem.detail.totpNotSetUp',
  'Email is already in use': 'problem.detail.emailTaken',
  'Wallet is already linked to another identity': 'problem.detail.walletTaken',
  'This passkey is already registered.': 'problem.detail.passkeyTaken',
  'This passkey is the only way into the account. Add an email address, a password or another passkey first.':
    'problem.detail.passkeyOnlyWay',
  'This passkey request expired or was already used. Try again.': 'problem.detail.passkeyExpired',
  'Challenge expired or already used': 'problem.detail.passkeyExpired',
  'The passkey could not be verified. Try again, or sign in another way.': 'problem.detail.passkeyUnverified',
  'The passkey could not be saved. Try again.': 'problem.detail.passkeyNotSaved',
  'This passkey is not registered for sign-in here. Sign in with an email code, then add a passkey in account settings.':
    'problem.detail.passkeyUnknown',
  'This passkey was refused: its use counter went backwards, which happens when a copy of the authenticator is in use. Sign in another way and remove it.':
    'problem.detail.passkeyCounter',
  'Open this link in the browser where you are signed in to the account': 'problem.detail.sameBrowser',
  'Invalid or expired user_code': 'problem.detail.deviceCode',
  'Invalid or expired device code': 'problem.detail.deviceCode',
}

/** Text written for a log, not for a person: an exception's name, a route, a stack. */
function technical(detail: string): boolean {
  return /Exception|Error:|^Cannot (GET|POST|PUT|PATCH|DELETE) |^Validation failed for|\bat \w+\.\w+ \(/.test(detail)
}

function isKey(key: string): key is ProblemKey {
  return Object.prototype.hasOwnProperty.call(enProblem, key)
}

/** "in 3 minutes", in the page's language; undefined for a wait not worth naming. */
function when(seconds: number, locale: LocaleCode): string | undefined {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined
  try {
    const format = new Intl.RelativeTimeFormat(locale, { numeric: 'always' })
    if (seconds < 90) return format.format(Math.max(1, Math.ceil(seconds)), 'second')
    if (seconds < 90 * 60) return format.format(Math.ceil(seconds / 60), 'minute')
    return format.format(Math.ceil(seconds / 3600), 'hour')
  } catch {
    return undefined
  }
}

function fieldNames(fields: string[], t: Translate): string | undefined {
  const names = fields.map((field) => {
    const key = `problem.field.${field}`
    return isKey(key) ? t(key) : undefined
  })
  // A field without a name here is one the form does not show under that name.
  return names.length && names.every(Boolean) ? [...new Set(names)].join(', ') : undefined
}

export interface ProblemContext {
  /** The HTTP status, where the body may not be a problem document. */
  status?: number
  /** The `Retry-After` header, in seconds. */
  retryAfter?: number
  /** `breach_count` of a `password_breached` refusal. */
  breachCount?: number
  t?: Translate
  locale?: LocaleCode
}

function sentenceFor(code: string, problem: Problem, context: ProblemContext, t: Translate, locale: LocaleCode): string {
  const support = BRAND.contactEmail
  if (code === 'rate_limited') {
    const wait = context.retryAfter === undefined ? undefined : when(context.retryAfter, locale)
    return wait ? t('problem.rate_limited.when', { when: wait }) : t('problem.rate_limited')
  }
  if (code === 'password_breached') {
    return context.breachCount
      ? t('problem.password_breached', { count: context.breachCount })
      : t('problem.password_breached.unknown')
  }
  if (code === 'validation_failed') {
    const fields = fieldNames(problem.fields, t)
    return fields ? t('problem.validation_failed.fields', { fields }) : t('problem.validation_failed')
  }
  const key = `problem.${code}`
  if (!isKey(key)) return t('problem.unknown', { code, support })
  return t(key, { support })
}

/**
 * The sentence for a refusal, or undefined when there is no answer of the
 * server to speak of (the request never arrived: the caller says so).
 */
export function problemText(data: unknown, context: ProblemContext = {}): string | undefined {
  const t = context.t ?? translate
  const locale = context.locale ?? currentLocale()
  const problem = problemOf(data)
  const status = problem.status ?? context.status
  const code = problem.code ?? (status === undefined ? undefined : (BY_STATUS[status] ?? (status >= 500 ? 'internal' : undefined)))
  const detail = problem.detail

  if (detail && DETAILS[detail]) return t(DETAILS[detail])
  // "This wallet / This Telegram account / This passkey is the only way into the account. ..."
  if (detail && / is the only way into the account\. /.test(detail)) return t('problem.detail.lastWayIn')
  if (!code) {
    // An OAuth error body, or one from a service that sends no code.
    if (detail && locale === 'en' && !technical(detail)) return detail
    return status === undefined ? undefined : t('problem.unknown', { code: String(status), support: BRAND.contactEmail })
  }
  const known = isKey(`problem.${code}`)
  if ((BROAD.has(code) || !known) && detail && locale === 'en' && !technical(detail)) return detail
  return sentenceFor(code, problem, context, t, locale)
}

interface Failed {
  response?: { status?: number; data?: unknown; headers?: unknown }
  status?: number
  body?: unknown
}

function retryAfterOf(headers: unknown): number | undefined {
  const bag = headers as { get?: (name: string) => unknown; [name: string]: unknown } | null | undefined
  if (!bag) return undefined
  const raw = typeof bag.get === 'function' ? bag.get('retry-after') : bag['retry-after']
  const seconds = Number(raw)
  return raw != null && raw !== '' && Number.isFinite(seconds) ? seconds : undefined
}

function breachCountOf(data: unknown): number | undefined {
  const count = (data as { breach_count?: unknown } | null | undefined)?.breach_count
  return typeof count === 'number' && count > 0 ? count : undefined
}

/** The context an HTTP answer gives: its status, how long to wait, the breach count. */
export function contextOf(status: number | undefined, headers: unknown, data: unknown): ProblemContext {
  return { status, retryAfter: retryAfterOf(headers), breachCount: breachCountOf(data) }
}

/**
 * The sentence for a thrown error: an axios error, or one a fetch wrapper
 * threw with the answer's `status` and `body` on it. `fallback` is what the
 * page says when the request got no answer at all.
 */
export function problemTextOfError(error: unknown, fallback: string, t?: Translate): string {
  const failed = (error ?? {}) as Failed
  const response = failed.response
  if (response) {
    return problemText(response.data, { ...contextOf(response.status, response.headers, response.data), t }) ?? fallback
  }
  if (failed.body !== undefined || failed.status !== undefined) {
    return problemText(failed.body, { ...contextOf(failed.status, undefined, failed.body), t }) ?? fallback
  }
  return fallback
}

/** Fills `message` of an API error body with what to show (lib/api.ts). */
export function withShownMessage(data: unknown, context: ProblemContext = {}): void {
  if (typeof data !== 'object' || data === null) return
  const shown = problemText(data, context)
  if (shown) (data as { message?: unknown }).message = shown
}
