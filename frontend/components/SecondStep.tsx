'use client'

import { useEffect, useState } from 'react'
import { ShieldCheck, ArrowLeft } from 'lucide-react'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { OAuthParams, buildLoginUrl } from '@/lib/oauthHelpers'
import { problemOfError } from '@/lib/problem'
import { afterSecondStep, type SecondStepDone } from '@/lib/secondStep'
import { useT } from '@/lib/i18n'
import { Input, Button, Card, CardHeader } from '@/components/ui'

interface SecondStepProps {
  oauthParams: OAuthParams
}

type Mode = 'app' | 'backup'
type Failure = { kind: 'invalid' | 'generic' } | { kind: 'locked'; seconds: number } | null

const SHAPE: Record<Mode, RegExp> = { app: /^\d{6}$/, backup: /^[0-9A-F]{8}$/ }

/** What the field keeps of what was typed or pasted. */
function clean(mode: Mode, raw: string): string {
  return mode === 'app'
    ? raw.replace(/\D/g, '').slice(0, 6)
    : raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase().slice(0, 8)
}

/**
 * The second step of a sign-in: the code of the authenticator app, or one
 * of the backup codes. The first factor is already proven and held by the
 * server for a few minutes in this browser's session; nothing here knows or
 * shows whose sign-in it is. When that time is over, or there is no pending
 * step at all, the person is sent back to the sign-in page.
 */
export default function SecondStep({ oauthParams }: SecondStepProps) {
  const t = useT()
  const [mode, setMode] = useState<Mode>('app')
  const [code, setCode] = useState('')
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<Failure>(null)
  const [expired, setExpired] = useState(false)

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    api
      .get('/auth/second-step')
      .then(({ data }) => {
        if (cancelled) return
        if (!data?.pending) return setExpired(true)
        const left = typeof data.expires_in === 'number' ? data.expires_in : 300
        timer = setTimeout(() => setExpired(true), left * 1000)
      })
      .catch(() => {
        /* the submit says what is wrong */
      })
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [])

  const duration = (seconds: number): string => {
    if (seconds < 90) return t('secondStep.time.seconds', { n: seconds })
    if (seconds < 90 * 60) return t('secondStep.time.minutes', { n: Math.ceil(seconds / 60) })
    return t('secondStep.time.hours', { n: Math.ceil(seconds / 3600) })
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!SHAPE[mode].test(code)) return setFailure({ kind: 'invalid' })
    setLoading(true)
    setFailure(null)
    try {
      const { data } = await api.post<SecondStepDone>('/auth/second-step', { code })
      authStorage.save({ accessToken: data.access_token, userId: data.user?.id })
      // A full navigation: what follows reads the session the server just bound.
      window.location.href = afterSecondStep(data, oauthParams)
    } catch (error: any) {
      const status = error?.response?.status
      const body = error?.response?.data as { retry_after?: unknown } | undefined
      if (status === 401) setExpired(true)
      else if (status === 429) {
        const seconds = typeof body?.retry_after === 'number' ? body.retry_after : 60
        setFailure({ kind: 'locked', seconds })
      } else if (problemOfError(error).code === 'invalid_code' || status === 400) {
        setFailure({ kind: 'invalid' })
      } else setFailure({ kind: 'generic' })
      setCode('')
      setLoading(false)
    }
  }

  const switchMode = () => {
    setMode(mode === 'app' ? 'backup' : 'app')
    setCode('')
    setFailure(null)
  }

  const startOver = (
    <a
      href={buildLoginUrl(oauthParams)}
      className="w-full inline-flex items-center justify-center gap-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
    >
      <ArrowLeft className="w-3.5 h-3.5" />
      {t('secondStep.startOver')}
    </a>
  )

  if (expired) {
    return (
      <Card>
        <CardHeader
          icon={<ShieldCheck className="w-8 h-8 text-white" />}
          iconClassName="from-sky-500 to-cyan-600"
          title={t('secondStep.title')}
          description={t('secondStep.error.expired')}
        />
        {startOver}
      </Card>
    )
  }

  const message =
    failure?.kind === 'locked'
      ? t('secondStep.error.locked', { time: duration(failure.seconds) })
      : failure?.kind === 'invalid'
        ? t('secondStep.error.invalid')
        : failure
          ? t('secondStep.error.generic')
          : null

  return (
    <Card>
      <CardHeader
        icon={<ShieldCheck className="w-8 h-8 text-white" />}
        iconClassName="from-sky-500 to-cyan-600"
        title={t('secondStep.title')}
        description={mode === 'app' ? t('secondStep.subtitle.app') : t('secondStep.subtitle.backup')}
      />
      <form onSubmit={submit} className="space-y-6">
        <Input
          type="text"
          label={mode === 'app' ? t('secondStep.field.app') : t('secondStep.field.backup')}
          value={code}
          onChange={(e) => setCode(clean(mode, e.target.value))}
          placeholder={mode === 'app' ? '123456' : 'A1B2C3D4'}
          inputMode={mode === 'app' ? 'numeric' : 'text'}
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          autoFocus
          required
        />
        {mode === 'backup' && (
          <p className="text-xs text-[var(--text-muted)]">{t('secondStep.backup.note')}</p>
        )}
        {message && (
          <p role="alert" className="text-sm text-[color:var(--danger)]">
            {message}
          </p>
        )}
        <Button
          type="submit"
          loading={loading}
          disabled={!SHAPE[mode].test(code)}
          icon={<ShieldCheck className="w-5 h-5" />}
        >
          {loading ? t('secondStep.cta.checking') : t('secondStep.cta')}
        </Button>
        <button
          type="button"
          onClick={switchMode}
          className="w-full inline-flex items-center justify-center text-xs text-[var(--accent)] hover:text-[var(--accent-hover)]"
        >
          {mode === 'app' ? t('secondStep.useBackup') : t('secondStep.useApp')}
        </button>
        {startOver}
        <p className="text-xs text-[var(--text-faint)] leading-relaxed">{t('secondStep.lost')}</p>
      </form>
    </Card>
  )
}
