'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { KeyRound, Mail, CheckCircle } from 'lucide-react'
import toast from 'react-hot-toast'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { afterSignInPath } from '@/lib/return-to'
import { OAuthParams, buildAuthorizeUrl, buildLoginUrl, buildPassthroughHref } from '@/lib/oauthHelpers'
import { goToSecondStep, owesSecondStep } from '@/lib/secondStep'
import { validateEmail, validatePassword } from '@/lib/validation'
import { useChallenge } from '@/components/Challenge'
import { useT } from '@/lib/i18n'
import { Input, Button, Card, CardHeader, FormError } from '@/components/ui'
import { problemOfError } from '@/lib/problem'

/**
 * Forgot / reset password, in two steps on one route:
 *   /reset-password?<oauth params>  -> ask for the email, send the link
 *   /reset-password?token=...       -> set the new password, then resume
 *
 * The OAuth params of the flow the person came from travel with the reset
 * request and are stored server-side next to the token (as on a magic link),
 * so the emailed link stays a bare token and finishing the reset drops an
 * invitee back into the client app that sent them, signed in.
 */

/** Only the params that are present — the DTO rejects nothing it lists, but nulls are noise. */
function presentParams(params: OAuthParams): OAuthParams | undefined {
  if (!params.clientId) return undefined
  return Object.fromEntries(
    Object.entries(params).filter(([, value]) => value != null && value !== ''),
  ) as OAuthParams
}

export function RequestResetForm({ oauthParams }: { oauthParams: OAuthParams }) {
  const t = useT()
  const challenge = useChallenge('signin', 'password_reset')
  const [email, setEmail] = useState(oauthParams.loginHint ?? '')
  const [emailTouched, setEmailTouched] = useState(false)
  const [loading, setLoading] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const emailKey = emailTouched ? validateEmail(email) : null
  const emailError = emailKey ? t(emailKey) : null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (validateEmail(email)) {
      setEmailTouched(true)
      return
    }
    setLoading(true)
    setError(null)
    try {
      await api.post(
        '/auth/password/reset-request',
        { email, oauthParams: presentParams(oauthParams) },
        { headers: challenge.headers() },
      )
      setSent(true)
    } catch (error: any) {
      setError(
        challenge.errorMessage(error) || error?.response?.data?.message || t('error.network'),
      )
    } finally {
      challenge.reset()
      setLoading(false)
    }
  }

  const backToLogin = buildLoginUrl({ ...oauthParams, loginHint: email || oauthParams.loginHint })

  return (
    <Card>
      <CardHeader
        icon={sent ? <CheckCircle className="w-4 h-4" aria-hidden="true" /> : <Mail className="w-4 h-4" aria-hidden="true" />}
        title={t('auth.reset.request.title')}
        description={sent ? t('auth.reset.request.sent', { email }) : t('auth.reset.request.subtitle')}
      />
      {!sent && (
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <Input
            type="email"
            name="email"
            label={t('common.email')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onBlur={() => setEmailTouched(true)}
            placeholder="you@example.com"
            autoComplete="email"
            required
            error={emailError ?? undefined}
          />
          {challenge.widget}
          <FormError message={error} />
          <Button type="submit" loading={loading} disabled={!email || challenge.pending} icon={<Mail className="w-4 h-4" aria-hidden="true" />}>
            {t('auth.reset.request.cta')}
          </Button>
        </form>
      )}
      <div className="mt-6 text-center">
        <a href={backToLogin} className="text-sm text-blue-600 dark:text-blue-400 hover:underline">
          {t('auth.reset.backToLogin')}
        </a>
      </div>
    </Card>
  )
}

export function SetPasswordForm({ token, oauthParams }: { token: string; oauthParams: OAuthParams }) {
  const t = useT()
  const router = useRouter()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [touched, setTouched] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)

  const [error, setError] = useState<string | null>(null)
  // The link itself was refused (old, used, cut short): no password will pass.
  const [linkDead, setLinkDead] = useState(false)

  const passwordKey = touched ? validatePassword(password) : null
  const passwordError = passwordKey ? t(passwordKey) : null
  const confirmError = touched && confirm && confirm !== password ? t('auth.reset.set.mismatch') : null
  const requestAgain = buildPassthroughHref('/reset-password', oauthParams)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (validatePassword(password)) return
    if (confirm !== password) {
      setError(t('auth.reset.set.mismatch'))
      return
    }
    setLoading(true)
    setError(null)
    try {
      const { data } = await api.post('/auth/password/reset', { token, password })
      // The password is changed. An account with two-step sign-in is signed
      // in only after its code.
      if (owesSecondStep(data)) return goToSecondStep()
      authStorage.save({ accessToken: data.access_token, userId: data.user?.id })
      toast.success(t('auth.reset.set.success'))

      const stored: OAuthParams | null = data.oauth_params ?? null
      const resume = stored?.clientId ? stored : oauthParams
      if (resume.clientId && resume.redirectUri && resume.codeChallenge) {
        window.location.href = buildAuthorizeUrl(resume)
      } else if (resume.clientId) {
        window.location.href = buildLoginUrl(resume)
      } else {
        router.push(afterSignInPath())
      }
    } catch (error: any) {
      const { code } = problemOfError(error)
      if (code === 'invalid_code') {
        setLinkDead(true)
        setError(t('auth.reset.error.link'))
      } else {
        setError(error?.response?.data?.message || t('error.network'))
      }
    } finally {
      setLoading(false)
    }
  }

  if (linkDead) {
    return (
      <Card>
        <CardHeader
          icon={<KeyRound className="w-4 h-4" aria-hidden="true" />}
          title={t('auth.reset.set.title')}
        />
        <FormError message={error} />
        <div className="mt-6 space-y-3 text-center">
          <a
            href={requestAgain}
            className="inline-flex w-full h-9 items-center justify-center rounded-md bg-[var(--accent)] px-3 text-sm font-medium text-white hover:bg-[var(--accent-hover)]"
          >
            {t('auth.reset.requestNew')}
          </a>
          <a href={buildLoginUrl(oauthParams)} className="block text-sm text-[var(--accent)] hover:underline">
            {t('auth.reset.backToLogin')}
          </a>
        </div>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader
        icon={<KeyRound className="w-4 h-4" aria-hidden="true" />}
        title={t('auth.reset.set.title')}
        description={t('auth.reset.set.subtitle')}
      />
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <Input
          type={showPassword ? 'text' : 'password'}
          name="new-password"
          label={t('auth.reset.set.password')}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onBlur={() => setTouched(true)}
          placeholder="••••••••"
          autoComplete="new-password"
          required
          showPasswordToggle
          isPasswordVisible={showPassword}
          onPasswordToggle={() => setShowPassword(!showPassword)}
          error={passwordError ?? undefined}
          helper={t('validation.password.rule')}
        />
        <Input
          type={showPassword ? 'text' : 'password'}
          name="confirm-password"
          label={t('auth.reset.set.confirm')}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="••••••••"
          autoComplete="new-password"
          required
          error={confirmError ?? undefined}
        />
        <FormError message={error} />
        <Button
          type="submit"
          loading={loading}
          disabled={!password || !confirm}
          icon={<KeyRound className="w-4 h-4" aria-hidden="true" />}
        >
          {t('auth.reset.set.cta')}
        </Button>
      </form>
    </Card>
  )
}
