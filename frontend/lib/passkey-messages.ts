/**
 * What to tell a person when a passkey ceremony does not finish.
 *
 * Two sources: the browser (a DOMException name, which @simplewebauthn keeps
 * on the error it throws) and the server (a stable `error` code beside the
 * message, src/auth/passkey-errors.ts). No imports, so the repository's test
 * runner holds it (test/frontend-passkey-messages.spec.ts).
 *
 * `null` means "say nothing": the ceremony was replaced by another one on
 * purpose (the autofill request gives way to the button).
 */
export type PasskeyCeremony = 'signin' | 'create' | 'confirm'

interface Failure {
  name?: string
  code?: string
  message?: string
  response?: { status?: number; data?: { error?: unknown; message?: unknown } }
}

const SERVER: Record<string, string> = {
  passkey_unknown:
    'This passkey is not registered for sign-in here. Sign in with an email code, then add a passkey in account settings.',
  passkey_challenge_expired: 'That took too long and the request expired. Try again.',
  passkey_verification_failed:
    'The passkey could not be verified. Try again, or sign in another way.',
  passkey_counter_regressed:
    'This passkey was refused: it looks like a copy of the authenticator is in use. Sign in another way and remove it.',
  passkey_registration_failed: 'The passkey could not be saved. Try again.',
  passkey_already_registered: 'This passkey is already registered.',
  last_sign_in_method:
    'This passkey is the only way into the account. Add an email address, a password or another passkey first.',
  passkey_step_up_required:
    'An operator account adds a passkey only after confirming with a passkey it already has.',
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
    const code = typeof response.data?.error === 'string' ? response.data.error : ''
    if (SERVER[code]) return SERVER[code]
    if (response.status === 429) return 'Too many attempts. Wait a minute and try again.'
    // A refusal the server worded itself (a disabled account, a recent sign-in needed).
    if (response.status && response.status < 500 && typeof response.data?.message === 'string') {
      return response.data.message
    }
    return FALLBACK[ceremony]
  }
  return fromBrowser(failure, ceremony) ?? FALLBACK[ceremony]
}
