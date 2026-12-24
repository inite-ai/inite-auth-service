'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Fingerprint, Mail } from 'lucide-react'
import { startAuthentication } from '@simplewebauthn/browser'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { setReauthPrompt } from '@/lib/reauth'
import { useT } from '@/lib/i18n'
import { Button, Input, Sheet } from '@/components/ui'

/**
 * "Confirm it's you": shown when the server refuses a change to credentials
 * because the sign-in is not recent (lib/reauth.ts). Three ways to answer:
 * a passkey of this account, a code mailed to its address, or signing in
 * again. The first two raise this session in place, and the request that was
 * refused is then repeated by the API client. Only the ways this account has
 * are offered: one with no passkey and no confirmed address signs in again.
 */
const auth = () => {
  const token = authStorage.getValidToken()
  return token ? { headers: { Authorization: `Bearer ${token}` } } : undefined
}

type Ways = { passkey: boolean; code: boolean }
const SIGN_IN = '/login?account=login'

export function ReauthPrompt() {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<'passkey' | 'send' | 'verify' | null>(null)
  const [codeSent, setCodeSent] = useState(false)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  // null while the account's sign-in methods are being read.
  const [ways, setWays] = useState<Ways | null>(null)
  const answer = useRef<((confirmed: boolean) => void) | null>(null)

  const declined = useRef('')
  declined.current = t('reauth.declined')

  useEffect(
    () =>
      setReauthPrompt(
        () =>
          new Promise<boolean>((resolve) => {
            answer.current = resolve
            setCodeSent(false)
            setCode('')
            setError(null)
            setOpen(true)
          }),
        () => declined.current,
      ),
    [],
  )

  useEffect(() => {
    if (!open) return
    let current = true
    setWays(null)
    api
      .get('/auth/identity/security-status', auth())
      .then(({ data }) => {
        if (current) setWays({ passkey: data.passkeysCount > 0, code: !!data.emailVerified })
      })
      // Unknown: offer both, each says so itself when it cannot be used.
      .catch(() => current && setWays({ passkey: true, code: true }))
    return () => {
      current = false
    }
  }, [open])

  const finish = useCallback((confirmed: boolean) => {
    setOpen(false)
    setBusy(null)
    answer.current?.(confirmed)
    answer.current = null
  }, [])

  const withPasskey = async () => {
    setBusy('passkey')
    setError(null)
    try {
      const { data: options } = await api.post('/auth/passkey/step-up/options', {}, auth())
      const response = await startAuthentication({ optionsJSON: options })
      const { data } = await api.post('/auth/passkey/step-up/verify', { response }, auth())
      if (data.access_token) authStorage.save({ accessToken: data.access_token })
      finish(true)
    } catch {
      setError(t('reauth.passkey.failed'))
      setBusy(null)
    }
  }

  const sendCode = async () => {
    setBusy('send')
    setError(null)
    try {
      await api.post('/auth/otp/mfa/request', { channel: 'email' }, auth())
      setCodeSent(true)
    } catch {
      setError(t('reauth.code.sendFailed'))
    } finally {
      setBusy(null)
    }
  }

  const verifyCode = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy('verify')
    setError(null)
    try {
      await api.post('/auth/otp/mfa/verify', { code }, auth())
      finish(true)
    } catch {
      setError(t('reauth.code.invalid'))
      setBusy(null)
    }
  }

  return (
    <Sheet
      open={open}
      onClose={() => finish(false)}
      title={t('reauth.title')}
      width="sm"
    >
      <div className="space-y-4">
        <p className="text-sm text-[var(--text)]">{t('reauth.subtitle')}</p>
        {ways && (
          <p className="text-sm text-[var(--text-muted)]">
            {ways.passkey || ways.code ? t('reauth.body') : t('reauth.none')}
          </p>
        )}
        {ways?.passkey && (
          <Button
            onClick={withPasskey}
            disabled={busy !== null}
            icon={<Fingerprint className="w-4 h-4" />}
          >
            {busy === 'passkey' ? t('reauth.passkey.waiting') : t('reauth.passkey')}
          </Button>
        )}
        {!ways?.code ? null : codeSent ? (
          <form onSubmit={verifyCode} className="space-y-3">
            <p className="text-sm text-[var(--text-muted)]">{t('reauth.code.sent')}</p>
            <Input
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              aria-label={t('reauth.code.label')}
              placeholder="000000"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
            <Button type="submit" disabled={busy !== null || code.length !== 6}>
              {t('reauth.code.confirm')}
            </Button>
          </form>
        ) : (
          <Button
            variant={ways.passkey ? 'secondary' : 'primary'}
            onClick={sendCode}
            disabled={busy !== null}
            icon={<Mail className="w-4 h-4" />}
          >
            {t('reauth.code.send')}
          </Button>
        )}
        {error && (
          <p role="alert" className="text-sm text-[color:var(--danger)]">
            {error}
          </p>
        )}
        {ways && !ways.passkey && !ways.code ? (
          <Button onClick={() => window.location.assign(SIGN_IN)}>{t('reauth.signInAgain')}</Button>
        ) : (
          <a
            href={SIGN_IN}
            className="block text-center text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            {t('reauth.signInAgain')}
          </a>
        )}
      </div>
    </Sheet>
  )
}
