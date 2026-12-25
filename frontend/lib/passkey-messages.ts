/**
 * What to tell a person when a passkey ceremony does not finish.
 *
 * Two sources: the browser (a DOMException name, which @simplewebauthn keeps
 * on the error it throws) and the server (the `detail` of its problem
 * document, lib/problem.ts). Nothing here needs a browser, so the
 * repository's test runner holds it (test/frontend-passkey-messages.spec.ts).
 *
 * `null` means "say nothing": the ceremony was replaced by another one on
 * purpose (the autofill request gives way to the button).
 */
import { problemOf } from './problem'

export type PasskeyCeremony = 'signin' | 'create' | 'confirm'

interface Failure {
  name?: string
  code?: string
  message?: string
  response?: { status?: number; data?: unknown }
}

const CLOSED: Record<PasskeyCeremony, string> = {
  signin:
    'No passkey was used: the prompt was closed or timed out, or this device has no passkey for this site. Try again, or sign in with an email code.',
  create: 'The passkey was not created: the prompt was closed or timed out. Try again.',
  confirm: 'Not confirmed: the prompt was closed or timed out. Try again.',
}

const FALLBACK: Record<PasskeyCeremony, string> = {
  signin: 'Passkey sign-in failed. Try again, or sign in another way.',
  create: 'The passkey was not created. Try again.',
  confirm: 'Passkey confirmation failed. Try again.',
}

/** The ceremony was cancelled by this page to start another one. */
export function isPasskeyAbort(error: unknown): boolean {
  const failure = (error ?? {}) as Failure
  return failure.name === 'AbortError' || failure.code === 'ERROR_CEREMONY_ABORTED'
}

function fromBrowser(failure: Failure, ceremony: PasskeyCeremony): string | undefined {
  switch (failure.name) {
    case 'NotAllowedError':
      return CLOSED[ceremony]
    case 'InvalidStateError':
      return ceremony === 'create'
        ? 'This device already has a passkey for this account.'
        : FALLBACK[ceremony]
    case 'SecurityError':
      return 'Passkeys cannot be used on this address.'
    case 'NotSupportedError':
    case 'ConstraintError':
      return 'This device cannot create the kind of passkey this site needs (one protected by a screen lock, PIN or biometrics).'
    default:
      return /not supported/i.test(failure.message ?? '')
        ? 'This browser does not support passkeys.'
        : undefined
  }
}

export function passkeyFailureMessage(error: unknown, ceremony: PasskeyCeremony): string | null {
  if (isPasskeyAbort(error)) return null
  const failure = (error ?? {}) as Failure
  const response = failure.response
  if (response) {
    const problem = problemOf(response.data)
    const status = response.status ?? problem.status ?? 500
    if (status === 429 || problem.code === 'rate_limited') {
      return 'Too many attempts. Wait a minute and try again.'
    }
    // A refusal is worded by the server for the person (src/auth/passkey-errors.ts):
    // an unknown passkey, an expired request, a disabled account.
    if (status < 500 && problem.detail) return problem.detail
    return FALLBACK[ceremony]
  }
  return fromBrowser(failure, ceremony) ?? FALLBACK[ceremony]
}
