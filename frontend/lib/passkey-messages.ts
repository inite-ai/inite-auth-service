/**
 * What to tell a person when a passkey ceremony does not finish, in the
 * language of the page.
 *
 * Two sources: the browser (a DOMException name, which @simplewebauthn keeps
 * on the error it throws) and the server (a problem document, said by
 * lib/problem-text.ts). Nothing here needs a browser, so the repository's
 * test runner holds it (test/frontend-passkey-messages.spec.ts).
 *
 * `null` means "say nothing": the ceremony was replaced by another one on
 * purpose (the autofill request gives way to the button).
 */
import { currentLocale, translate, type LocaleCode, type Translate } from './i18n/current'
import { problemOf } from './problem'
import { contextOf, problemText } from './problem-text'

export type PasskeyCeremony = 'signin' | 'create' | 'confirm'

interface Failure {
  name?: string
  code?: string
  message?: string
  response?: { status?: number; data?: unknown; headers?: unknown }
}

export interface PasskeyMessageOptions {
  t?: Translate
  locale?: LocaleCode
}

/** The ceremony was cancelled by this page to start another one. */
export function isPasskeyAbort(error: unknown): boolean {
  const failure = (error ?? {}) as Failure
  return failure.name === 'AbortError' || failure.code === 'ERROR_CEREMONY_ABORTED'
}

function fromBrowser(failure: Failure, ceremony: PasskeyCeremony, t: Translate): string | undefined {
  switch (failure.name) {
    case 'NotAllowedError':
      return t(`passkey.closed.${ceremony}`)
    case 'InvalidStateError':
      return ceremony === 'create' ? t('passkey.exists') : t(`passkey.failed.${ceremony}`)
    case 'SecurityError':
      return t('passkey.insecureAddress')
    case 'NotSupportedError':
    case 'ConstraintError':
      return t('passkey.deviceUnsupported')
    default:
      return /not supported/i.test(failure.message ?? '') ? t('passkey.browserUnsupported') : undefined
  }
}

export function passkeyFailureMessage(
  error: unknown,
  ceremony: PasskeyCeremony,
  options: PasskeyMessageOptions = {},
): string | null {
  if (isPasskeyAbort(error)) return null
  const t = options.t ?? translate
  const locale = options.locale ?? currentLocale()
  const failure = (error ?? {}) as Failure
  const response = failure.response
  if (response) {
    const problem = problemOf(response.data)
    const status = response.status ?? problem.status ?? 500
    const context = { ...contextOf(status, response.headers, response.data), t, locale }
    if (status === 429 || problem.code === 'rate_limited') {
      return problemText({ code: 'rate_limited' }, context) ?? t(`passkey.failed.${ceremony}`)
    }
    if (status >= 500) return t(`passkey.failed.${ceremony}`)
    // A refusal is worded by the server for the person (src/auth/passkey-errors.ts):
    // an unknown passkey, an expired request, a disabled account. In English
    // that sentence is shown; elsewhere, the entry that says the same.
    if (locale === 'en' && problem.detail) return problem.detail
    if (problem.code) return problemText(response.data, context) ?? t(`passkey.failed.${ceremony}`)
    return t(`passkey.failed.${ceremony}`)
  }
  return fromBrowser(failure, ceremony, t) ?? t(`passkey.failed.${ceremony}`)
}
