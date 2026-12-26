'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import { motion } from 'framer-motion'
import {
  Tv,
  CheckCircle2,
  XCircle,
  Loader2,
  Shield,
  ArrowRight,
} from 'lucide-react'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { AppHeader } from '@/components/AppHeader'
import { Button } from '@/components/ui'
import { ScopeList } from '@/components/ScopeList'
import { useT } from '@/lib/i18n'

/**
 * OAuth 2.0 Device Authorization Grant (RFC 8628) — verification UI.
 *
 * The device prints `?user_code=ABCD-EFGH` (or the user types it).
 * We resolve the row, demand the user be authenticated, then show
 * a one-screen approve/deny.
 */
function DeviceVerifyContent() {
  const t = useT()
  const router = useRouter()
  const searchParams = useSearchParams()

  const [userCode, setUserCode] = useState(searchParams.get('user_code') ?? '')
  // Approve stays off until the person confirms the code against their device.
  const [confirmed, setConfirmed] = useState(false)
  const [lookupBusy, setLookupBusy] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [device, setDevice] = useState<{
    // Single-use, bound to this browser session: the approval is given on it.
    ticket: string
    user_code: string
    client_id: string
    client_name?: string | null
    client_verified?: boolean
    requested_from?: string | null
    scope: string | null
    resource?: string | null
    status: string
    expires_at: string
  } | null>(null)
  const [result, setResult] = useState<'approved' | 'denied' | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Require an authenticated session before showing the approve UI.
  const [authChecked, setAuthChecked] = useState(false)
  const [authed, setAuthed] = useState(false)

  useEffect(() => {
    const check = async () => {
      const token = authStorage.getValidToken()
      if (token) {
        setAuthed(true)
        setAuthChecked(true)
        return
      }
      try {
        const res = await fetch('/v1/auth/session/me', { credentials: 'include' })
        const data = await res.json()
        if (data.authenticated && data.access_token) {
          authStorage.save({
            accessToken: data.access_token,
            userId: data.user?.id,
          })
          setAuthed(true)
        }
      } catch {
        /* not logged in */
      } finally {
        setAuthChecked(true)
      }
    }
    check()
  }, [])

  const lookupCode = async (codeOverride?: string) => {
    const code = (codeOverride ?? userCode).trim().toUpperCase()
    if (!code) {
      setError(t('device.enterCode'))
      return
    }
    setLookupBusy(true)
    setError(null)
    try {
      // The server answers with what to show and the ticket the answer needs.
      // It wants the browser session, whatever token this tab still holds.
      const { data } = await api.post('/oauth/device/request', { user_code: code })
      setConfirmed(false)
      setDevice(data)
    } catch (err: any) {
      if (err?.response?.status === 401) {
        setDevice(null)
        setAuthed(false)
        return
      }
      // The refusal's sentence in the language of the page (lib/api.ts).
      setError(err?.response?.data?.message ?? t(err?.response ? 'device.notFound' : 'error.network'))
      setDevice(null)
    } finally {
      setLookupBusy(false)
    }
  }

  // Auto-lookup if the user followed verification_uri_complete.
  useEffect(() => {
    const presetCode = searchParams.get('user_code')
    if (presetCode && authChecked && authed) {
      lookupCode(presetCode)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, authChecked, authed])

  const decide = async (decision: 'approve' | 'deny') => {
    if (!device) return
    setActionBusy(true)
    setError(null)
    try {
      await api.post('/oauth/device/approve', { ticket: device.ticket, decision })
      setResult(decision === 'approve' ? 'approved' : 'denied')
    } catch (err: any) {
      if (err?.response?.status === 401) {
        setDevice(null)
        setAuthed(false)
        return
      }
      setError(
        `${err?.response?.data?.message ?? t(err?.response ? 'device.approvalFailed' : 'error.network')} ${t('device.enterAgain')}`,
      )
      // A ticket answers once: ask again before another try.
      setDevice(null)
    } finally {
      setActionBusy(false)
    }
  }

  const here = `/device${userCode ? `?user_code=${encodeURIComponent(userCode)}` : ''}`
  const panel = 'bg-[var(--bg-elevated)] border border-[var(--border)] rounded-lg p-6 sm:p-8 max-w-md w-full'

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center">
        <Loader2 className="w-8 h-8 text-[var(--accent)] animate-spin" aria-hidden="true" />
      </div>
    )
  }

  if (!authed) {
    return (
      <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center p-4">
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className={`${panel} text-center`}>
          <Shield className="w-12 h-12 text-[var(--accent)] mx-auto mb-4" aria-hidden="true" />
          <h1 className="text-2xl font-bold text-[var(--text)] mb-2">{t('device.signIn.title')}</h1>
          <p className="text-[var(--text-muted)] text-sm mb-6">{t('device.signIn.body')}</p>
          {/* The sign-in screen remembers this path and comes back to it (lib/return-to.ts). */}
          <Button size="lg" onClick={() => router.push(`/login?return=${encodeURIComponent(here)}`)}>
            {t('common.signIn')}
          </Button>
        </motion.div>
      </div>
    )
  }

  if (result) {
    const ok = result === 'approved'
    return (
      <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center p-4">
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className={`${panel} text-center`}
          role="status"
        >
          {ok ? (
            <CheckCircle2 className="w-16 h-16 text-[color:var(--success)] mx-auto mb-4" aria-hidden="true" />
          ) : (
            <XCircle className="w-16 h-16 text-[color:var(--danger)] mx-auto mb-4" aria-hidden="true" />
          )}
          <h1 className="text-2xl font-bold text-[var(--text)] mb-2">
            {ok ? t('device.approved.title') : t('device.denied.title')}
          </h1>
          <p className="text-[var(--text-muted)] text-sm">
            {ok ? t('device.approved.body') : t('device.denied.body')}
          </p>
        </motion.div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader hideUserMenu context={t('device.header')} />
      <motion.div
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }}
        className="px-4"
      >
        <div className={`${panel} mx-auto mt-8 sm:mt-12`}>
          <div className="text-center mb-6">
            <Tv className="w-12 h-12 text-[var(--accent)] mx-auto mb-3" aria-hidden="true" />
            <h1 className="text-2xl font-bold text-[var(--text)] mb-1">{t('device.title')}</h1>
            {!device && <p className="text-[var(--text-muted)] text-sm">{t('device.prompt')}</p>}
          </div>

          {!device && (
            <form
              className="space-y-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault()
                void lookupCode()
              }}
            >
              <label htmlFor="user-code" className="sr-only">
                {t('device.enterCode')}
              </label>
              <input
                id="user-code"
                name="user_code"
                autoFocus
                value={userCode}
                onChange={(e) => setUserCode(e.target.value.toUpperCase())}
                placeholder="ABCD-EFGH"
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'user-code-error' : undefined}
                className="w-full px-5 py-4 bg-[var(--bg)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] placeholder:text-[var(--text-faint)] text-center font-mono tracking-[0.3em] text-xl focus:outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-ring)] transition"
              />
              {error && (
                <p id="user-code-error" role="alert" className="text-sm text-[color:var(--danger)]">
                  {error}
                </p>
              )}
              <Button
                type="submit"
                size="lg"
                loading={lookupBusy}
                disabled={!userCode.trim()}
                iconTrailing={<ArrowRight className="w-4 h-4" aria-hidden="true" />}
              >
                {t('device.continue')}
              </Button>
            </form>
          )}

          {device && (
            <div className="space-y-4">
              <div className="bg-[var(--bg-overlay)] border border-[var(--border)] rounded-lg p-4">
                <p className="text-[var(--text)] text-sm">
                  <span className="font-semibold">{device.client_name || device.client_id}</span>{' '}
                  {t('device.wants')}
                </p>
                {!device.client_verified && (
                  <p className="text-xs font-medium text-[color:var(--warning)] mt-2">{t('device.unverified')}</p>
                )}
                {device.requested_from && (
                  <p className="text-xs text-[var(--text-muted)] mt-2 break-all">
                    {t('device.requestedFrom', { address: device.requested_from })}
                  </p>
                )}
                <p className="text-xs text-[var(--text-muted)] mt-3 mb-2">{t('device.permissions')}</p>
                <ScopeList scope={device.scope} />
                {device.resource && (
                  <p className="text-xs text-[var(--text-muted)] mt-3 break-all">
                    {t('device.resource', { resource: device.resource })}
                  </p>
                )}
              </div>

              {/* RFC 8628 §5.4: a link or code someone else sent must not be one click from approval. */}
              <p className="text-sm text-[var(--text)] bg-[color:var(--warning)]/10 border border-[color:var(--warning)]/50 rounded-lg p-3">
                {t('device.warning')}
              </p>
              <label className="flex items-start gap-2 text-sm text-[var(--text)]">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                <span>{t('device.confirm', { code: device.user_code })}</span>
              </label>

              <div className="flex gap-2">
                <Button variant="secondary" size="lg" onClick={() => decide('deny')} disabled={actionBusy} className="flex-1">
                  {t('device.deny')}
                </Button>
                <Button
                  size="lg"
                  onClick={() => decide('approve')}
                  loading={actionBusy}
                  disabled={!confirmed}
                  className="flex-1"
                >
                  {t('device.approve')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  )
}

export default function DeviceVerifyPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[var(--accent)] animate-spin" />
        </div>
      }
    >
      <DeviceVerifyContent />
    </Suspense>
  )
}
