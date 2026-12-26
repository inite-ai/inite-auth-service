import api from '../api'
import { authStorage } from '../authStorage'
import type { LocaleCode } from './current'

/**
 * The account keeps the language its mail is written in (`locale` of
 * GET /auth/identity/me). A signed-in person's choice in the language
 * switcher is saved there; signed out, the choice stays in the cookie and
 * the next sign-up takes it from the request.
 *
 * Best effort: the page is already in the chosen language, and a failed
 * save only means the next mail is in the language saved before.
 */
export async function saveAccountLocale(code: LocaleCode): Promise<void> {
  if (typeof window === 'undefined') return
  const token = authStorage.getValidToken()
  if (!token) return
  try {
    await api.put('/auth/identity/profile', { locale: code }, { headers: { Authorization: `Bearer ${token}` } })
  } catch {
    // Nothing to tell the person: see above.
  }
}
