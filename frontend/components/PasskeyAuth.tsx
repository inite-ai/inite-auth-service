'use client'

import { useState, useRef } from 'react'
import { Fingerprint, CheckCircle } from 'lucide-react'
import { startRegistration } from '@simplewebauthn/browser'
import toast from 'react-hot-toast'
import { useRouter } from 'next/navigation'
import { useChallenge } from '@/components/Challenge'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { afterSignInPath } from '@/lib/return-to'
import { OAuthParams, isOAuthFlow, buildConsentUrl } from '@/lib/oauthHelpers'
import { goToSecondStep, owesSecondStep } from '@/lib/secondStep'
import { passkeyFailureMessage } from '@/lib/passkey-messages'
import { usePasskeySignIn } from '@/components/passkey/use-passkey-sign-in'
import { validateEmail } from '@/lib/validation'
import { useCooldown } from '@/lib/use-cooldown'
import { useT } from '@/lib/i18n'
import { problemOfError } from '@/lib/problem'
import { Input, Button, Card, CardHeader, FormError } from '@/components/ui'

interface PasskeyAuthProps {
  oauthParams: OAuthParams
  initialMode?: 'login' | 'register'
}

const linkClass = 'text-sm text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline'
const mutedLinkClass =
  'text-sm text-[var(--text-muted)] hover:text-[var(--text)] hover:underline disabled:text-[var(--text-faint)] disabled:no-underline disabled:cursor-not-allowed'

export default function PasskeyAuth({ oauthParams, initialMode = 'login' }: PasskeyAuthProps) {
  const t = useT()
  const [loading, setLoading] = useState(false)
  // login_hint (an invite's address) prefills; the person can still change it.
  const [email, setEmail] = useState(oauthParams.loginHint ?? '')
  const [code, setCode] = useState('')
  const [mode, setMode] = useState<'login' | 'register'>(initialMode)
  // Registration: the email is proven with a one-time code before anything is
  // created, then the passkey is added to the now signed-in account. 'failed'
  // is a signed-in user whose authenticator said no: they may retry or go on.
  const [step, setStep] = useState<'email' | 'code' | 'failed'>('email')
  const [error, setError] = useState<string | null>(null)
  const challenge = useChallenge('signup', 'email_code')
  const resend = useCooldown()
  const signedInToken = useRef<string | null>(null)
  const router = useRouter()
  // window.location.href for OAuth to force a full reload + session check.
  const proceed = () => {
    if (isOAuthFlow(oauthParams)) {
      window.location.href = buildConsentUrl(oauthParams)
    } else {
      router.push(afterSignInPath())
    }
  }

  // Sign-in: the passkeys the browser suggests on the address field, and the
  // button (components/passkey/use-passkey-sign-in.ts). After it, the same
  // continuation as every other method: the consent page of the OAuth request
  // in flight, or the account page.
  const passkey = usePasskeySignIn({
    active: mode === 'login',
    onSignedIn: (data) => {
      setError(null)
      toast.success(t('auth.passkey.success.signin'))
      authStorage.save({ accessToken: data.access_token, userId: data.user?.id })
      proceed()
    },
    onError: (message) => setError(message),
  })

  const requestCode = async (again = false) => {
    const problem = validateEmail(email)
    if (problem) {
      setError(t(problem))
      return
    }
    setLoading(true)
    setError(null)
    try {
      // Always-generic response server-side: it does not say whether the
      // address already has an account. It does not need to — the code works
      // for both, and an existing account simply gets a passkey added.
      await api.post('/auth/otp/request', { email }, { headers: challenge.headers() })
      setStep('code')
      setCode('')
      resend.start()
      toast.success(t(again ? 'auth.resend.sent' : 'auth.otp.sent'))
    } catch (error: any) {
      setError(
        challenge.errorMessage(error) || error.response?.data?.message || t('error.network'),
      )
    } finally {
      challenge.reset()
      setLoading(false)
    }
  }

  const createPasskey = async (token: string) => {
    const auth = { headers: { Authorization: `Bearer ${token}` } }
    const { data: options } = await api.post('/auth/passkey/registration/options', {}, auth)
    // Server keeps the expected challenge in Redis; the client never sends it.
    const response = await startRegistration({ optionsJSON: options })
    await api.post('/auth/passkey/registration/verify', { response }, auth)
    toast.success(t('auth.passkey.success.added'))
    proceed()
  }

  const verifyCodeAndRegister = async () => {
    if (!/^\d{6}$/.test(code)) {
      setError(t('auth.otp.error.format'))
      return
    }
    setLoading(true)
    setError(null)
    try {
      // Proves the address, creates the account if there is none, and starts
      // the session — the same call the email-code sign-in makes.
      const { data } = await api.post('/auth/otp/verify', { email, code })
      // The address belongs to an account with two-step sign-in: it signs in
      // first, and adds a passkey from its account page.
      if (owesSecondStep(data)) return goToSecondStep()
      signedInToken.current = data.access_token
      authStorage.save({ accessToken: data.access_token, userId: data.user?.id })
    } catch (error: any) {
      setCode('')
      const { code: refusal, detail } = problemOfError(error)
      setError(
        refusal === 'invalid_code' && !/too many/i.test(detail ?? '')
          ? t('auth.otp.error.invalid')
          : error.response?.data?.message || t('error.network'),
      )
      setLoading(false)
      return
    }
    try {
      await createPasskey(signedInToken.current!)
    } catch (error: any) {
      setError(passkeyFailureMessage(error, 'create', { t }))
      setStep('failed')
    } finally {
      setLoading(false)
    }
  }

  const retryPasskey = async () => {
    if (!signedInToken.current) return
    setLoading(true)
    setError(null)
    try {
      await createPasskey(signedInToken.current)
    } catch (error: any) {
      setError(passkeyFailureMessage(error, 'create', { t }))
    } finally {
      setLoading(false)
    }
  }

  const switchMode = () => {
    setMode(mode === 'login' ? 'register' : 'login')
    setStep('email')
    setCode('')
    setError(null)
  }

  const icon = <Fingerprint className="w-4 h-4" aria-hidden="true" />

  return (
    <Card>
      <CardHeader
        icon={icon}
        title={mode === 'login' ? t('auth.passkey.title.login') : t('auth.passkey.title.create')}
        description={mode === 'login' ? t('auth.passkey.subtitle.login') : t('auth.passkey.subtitle.create')}
      />

      <div className="space-y-6">
        {mode === 'login' && (
          <>
            <Input
              type="email"
              name="username"
              // "username webauthn" lets supporting browsers surface saved
              // passkeys in the suggestions for this field. Nothing typed here
              // is sent: the browser offers the passkeys it has for this site.
              autoComplete="username webauthn"
              label={t('common.email')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
            <FormError message={error} />
            <Button onClick={passkey.signIn} loading={passkey.loading} icon={icon}>
              {passkey.loading ? t('auth.passkey.cta.authenticating') : t('auth.passkey.cta.signin')}
            </Button>
            <p className="text-xs text-[var(--text-muted)]">{t('auth.passkey.hint.login')}</p>
          </>
        )}

        {mode === 'register' && step === 'email' && (
          <form
            className="space-y-6"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              void requestCode()
            }}
          >
            <Input
              type="email"
              name="email"
              autoComplete="email"
              label={t('common.email')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              required
            />
            {challenge.widget}
            <FormError message={error} />
            <Button type="submit" loading={loading} disabled={!email || challenge.pending} icon={icon}>
              {loading ? t('auth.otp.cta.sending') : t('auth.otp.cta.send')}
            </Button>
          </form>
        )}

        {mode === 'register' && step === 'code' && (
          <form
            className="space-y-6"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              void verifyCodeAndRegister()
            }}
          >
            <p className="text-sm text-[var(--text-muted)]">{t('auth.passkey.code.sent', { email })}</p>
            <Input
              type="text"
              name="one-time-code"
              autoComplete="one-time-code"
              inputMode="numeric"
              label={t('auth.otp.field.code')}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="123456"
              autoFocus
              required
            />
            <FormError message={error} />
            <Button type="submit" loading={loading} disabled={code.length !== 6} icon={icon}>
              {loading ? t('auth.passkey.cta.creating') : t('auth.passkey.cta.confirm')}
            </Button>
            <div className="flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={() => void requestCode(true)}
                disabled={loading || resend.left > 0}
                className={mutedLinkClass}
              >
                {resend.left > 0 ? t('auth.resend.wait', { seconds: resend.left }) : t('auth.resend.code')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setStep('email')
                  setError(null)
                }}
                className={mutedLinkClass}
              >
                {t('auth.otp.useDifferent')}
              </button>
            </div>
          </form>
        )}

        {mode === 'register' && step === 'failed' && (
          <>
            <FormError message={error} />
            <p className="text-sm text-[var(--text-muted)]">{t('auth.passkey.failed.body')}</p>
            <Button onClick={retryPasskey} loading={loading} icon={icon}>
              {t('auth.challenge.retry')}
            </Button>
            <div className="text-center">
              <button type="button" onClick={proceed} className={linkClass}>
                {t('auth.passkey.skip')}
              </button>
            </div>
          </>
        )}
      </div>

      <div className="mt-6 text-center">
        <button type="button" onClick={switchMode} className={linkClass}>
          {mode === 'login' ? t('auth.passkey.switch.toRegister') : t('auth.passkey.switch.toLogin')}
        </button>
      </div>

      <Card variant="success" className="mt-8 p-4">
        <div className="flex items-start gap-3">
          <CheckCircle className="w-5 h-5 text-[color:var(--success)] shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="text-sm font-medium text-[var(--text)]">{t('auth.passkey.mostSecure')}</p>
            <p className="text-xs text-[var(--text-muted)] mt-1">{t('auth.passkey.mostSecureHint')}</p>
          </div>
        </div>
      </Card>
      <p className="mt-4 text-xs text-center text-[var(--text-muted)]">{t('auth.passkey.safariHint')}</p>
    </Card>
  )
}
