'use client'

import { useState } from 'react'
import { KeyRound, ArrowLeft } from 'lucide-react'
import toast from 'react-hot-toast'
import { useRouter } from 'next/navigation'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { afterSignInPath } from '@/lib/return-to'
import { OAuthParams, isOAuthFlow, buildConsentUrl } from '@/lib/oauthHelpers'
import { validateEmail } from '@/lib/validation'
import { Input, Button, Card, CardHeader, FormError } from '@/components/ui'
import { useChallenge } from '@/components/Challenge'
import { useCooldown } from '@/lib/use-cooldown'
import { useT } from '@/lib/i18n'
import { problemOfError } from '@/lib/problem'
import { goToSecondStep, owesSecondStep } from '@/lib/secondStep'

interface OtpAuthProps {
  oauthParams: OAuthParams
}

/**
 * Email one-time-passcode login. Two steps: request a code, then verify it.
 * On success the server establishes the first-party session and returns an
 * access token (same shape as magic-link), so we save it and continue the
 * OAuth flow / land on the account page exactly like the other methods.
 */
export default function OtpAuth({ oauthParams }: OtpAuthProps) {
  const router = useRouter()
  const t = useT()
  const challenge = useChallenge('signup', 'email_code')
  const [loading, setLoading] = useState(false)
  const [step, setStep] = useState<'request' | 'verify'>('request')
  // login_hint (an invite's address) prefills; the person can still change it.
  const [email, setEmail] = useState(oauthParams.loginHint ?? '')
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const resend = useCooldown()

  /** Ask for a code: the first one, or another to the same address. */
  const sendCode = async (again: boolean) => {
    const problem = validateEmail(email)
    if (problem) {
      setError(t(problem))
      return
    }
    setLoading(true)
    setError(null)
    try {
      // Always-generic response server-side (no account enumeration).
      await api.post('/auth/otp/request', { email }, { headers: challenge.headers() })
      setStep('verify')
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

  const verifyCode = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!/^\d{6}$/.test(code)) {
      setError(t('auth.otp.error.format'))
      return
    }
    setLoading(true)
    setError(null)
    try {
      const { data } = await api.post('/auth/otp/verify', { email, code })
      if (owesSecondStep(data)) return goToSecondStep()
      toast.success(t('auth.otp.success'))
      authStorage.save({
        accessToken: data.access_token,
        userId: data.user?.id,
      })
      if (isOAuthFlow(oauthParams)) {
        window.location.href = buildConsentUrl(oauthParams)
      } else {
        router.push(afterSignInPath())
      }
    } catch (error: any) {
      // A refused code is spent on the server after a few tries: clear the
      // field so the next one is typed, not edited.
      setCode('')
      setError(codeRefusal(error) ?? error.response?.data?.message ?? t('error.network'))
    } finally {
      setLoading(false)
    }
  }

  /** A wrong or old code, in this form's own words; "too many tries" keeps the server's. */
  const codeRefusal = (error: unknown): string | null => {
    const { code, detail } = problemOfError(error)
    return code === 'invalid_code' && !/too many/i.test(detail ?? '') ? t('auth.otp.error.invalid') : null
  }

  return (
    <Card>
      <CardHeader
        icon={<KeyRound className="w-4 h-4" aria-hidden="true" />}
        title={step === 'request' ? t('auth.otp.title.request') : t('auth.otp.title.verify')}
        description={
          step === 'request'
            ? t('auth.otp.subtitle.request')
            : t('auth.otp.subtitle.verify', { email })
        }
      />

      {step === 'request' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void sendCode(false)
          }}
          className="space-y-6"
          noValidate
        >
          <Input
            type="email"
            name="email"
            label={t('auth.otp.field.email')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            required
          />
          {challenge.widget}
          <FormError message={error} />
          <Button
            type="submit"
            loading={loading}
            disabled={!email || challenge.pending}
            icon={<KeyRound className="w-4 h-4" aria-hidden="true" />}
          >
            {loading ? t('auth.otp.cta.sending') : t('auth.otp.cta.send')}
          </Button>
        </form>
      ) : (
        <form onSubmit={verifyCode} className="space-y-6" noValidate>
          <Input
            type="text"
            name="one-time-code"
            label={t('auth.otp.field.code')}
            value={code}
            // No maxLength: a pasted "123 456" must arrive whole to be cleaned.
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="123456"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
          />
          <FormError message={error} />
          <Button
            type="submit"
            loading={loading}
            disabled={code.length !== 6}
            icon={<KeyRound className="w-4 h-4" aria-hidden="true" />}
          >
            {loading ? t('auth.otp.cta.verifying') : t('auth.otp.cta.verify')}
          </Button>

          <div className="flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={() => void sendCode(true)}
              disabled={loading || resend.left > 0}
              className="text-xs text-[var(--accent)] hover:text-[var(--accent-hover)] disabled:text-[var(--text-faint)] disabled:cursor-not-allowed"
            >
              {resend.left > 0 ? t('auth.resend.wait', { seconds: resend.left }) : t('auth.resend.code')}
            </button>
            <button
              type="button"
              onClick={() => {
                setStep('request')
                setCode('')
                setError(null)
              }}
              className="inline-flex items-center justify-center gap-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              {t('auth.otp.useDifferent')}
            </button>
          </div>
        </form>
      )}
    </Card>
  )
}
