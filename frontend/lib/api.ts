import axios, { type AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { authStorage } from './authStorage'
import { withShownMessage } from './problem'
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

type Retried = InternalAxiosRequestConfig & { reauthRetried?: boolean }

// A change to credentials needs a recent sign-in. When the server says so,
// ask the person to confirm (components/ReauthPrompt.tsx) and repeat the
// request once; the caller sees only the final answer.
// Before any other handler: what a component shows comes from the problem document (lib/problem.ts).
api.interceptors.response.use(undefined, (error: AxiosError) => {
  withShownMessage(error.response?.data)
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
