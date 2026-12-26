/**
 * Form validation helpers used by inline auth forms.
 *
 * Regex is intentionally lax — RFC 5322 is unparseable in practice and
 * stricter clients over-reject. The backend always re-validates and
 * delivery acts as ground truth; this is just to catch obvious typos
 * before the user submits.
 *
 * Each answers the dictionary key of what is wrong, so the form says it in
 * the language of the page: `t(validateEmail(email))`.
 */

import type { TKey } from './i18n/dictionary'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function validateEmail(email: string): TKey | null {
  if (!email) return 'validation.email.required'
  if (email.length > 320) return 'validation.email.tooLong'
  if (!EMAIL_RE.test(email)) return 'validation.email.invalid'
  return null
}

export function validatePassword(password: string): TKey | null {
  if (!password) return 'validation.password.required'
  if (password.length < 8) return 'validation.password.tooShort'
  return null
}
