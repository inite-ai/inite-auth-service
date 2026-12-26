import axios, { type AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { authStorage } from './authStorage'
import { currentLocale, translateIn } from './i18n/current'
import type { TKey } from './i18n/dictionary'
import { contextOf, withShownMessage } from './problem-text'
import { isReauthRequired, reauthDeclinedMessage, requestReauth } from './reauth'

// Backend mounted everything app-level under /v1 (URI versioning).
// Spec-pinned endpoints (.well-known/*, /health, /ready, /metrics)
// stay neutral — call those without baseURL when needed.
// Relative paths keep cookies first-party via the Traefik proxy.
const API_URL = '/v1'

const api = axios.create({
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  withCredentials: true, // CRITICAL: Send and receive cookies for SSO
})

// The language on screen, said with every request: the server writes a mail
// in it when the address has no account yet, and a new account starts with
// it. `Accept-Language` is a header a page may set (Fetch: CORS-safelisted).
api.interceptors.request.use((config) => {
  if (typeof window !== 'undefined') config.headers.set('Accept-Language', currentLocale())
  return config
})

type Retried = InternalAxiosRequestConfig & { reauthRetried?: boolean }

/**
 * The admin console is written in English whatever the visitor's language, and
 * an operator needs the server's exact reason: its refusals stay in English.
 */
function consoleLanguage(): { locale?: 'en'; t?: (key: TKey, vars?: Record<string, string | number>) => string } {
  if (typeof window === 'undefined' || !window.location.pathname.startsWith('/admin')) return {}
  return { locale: 'en', t: (key, vars) => translateIn('en', key, vars) }
}

// A change to credentials needs a recent sign-in. When the server says so,
// ask the person to confirm (components/ReauthPrompt.tsx) and repeat the
// request once; the caller sees only the final answer.
// Before any other handler: what a component shows is the refusal's sentence
// in the language of the page (lib/problem-text.ts), never the body as it came.
api.interceptors.response.use(undefined, (error: AxiosError) => {
  const response = error.response
  if (response) {
    // An answer that is not JSON (a proxy's error page) still gets a body to carry the sentence.
    if (typeof response.data !== 'object' || response.data === null) response.data = {}
    withShownMessage(response.data, { ...contextOf(response.status, response.headers, response.data), ...consoleLanguage() })
  }
  throw error
})

api.interceptors.response.use(undefined, async (error: AxiosError) => {
  const config = error.config as Retried | undefined
  if (!config || config.reauthRetried) throw error
  if (!isReauthRequired(error.response?.status, error.response?.data)) throw error
  if (!(await requestReauth())) {
    // Callers show `message`; without one they would report a network error.
    const message = reauthDeclinedMessage()
    if (message) (error.response!.data as { message?: string }).message = message
    throw error
  }
  config.reauthRetried = true
  // A passkey confirmation hands out a new token; a request that carried one takes it.
  const token = authStorage.getValidToken()
  if (token && config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return api.request(config)
})

export default api
