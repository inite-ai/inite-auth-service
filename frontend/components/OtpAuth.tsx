'use client'

import { useState } from 'react'
import { KeyRound, ArrowLeft } from 'lucide-react'
import toast from 'react-hot-toast'
import { useRouter } from 'next/navigation'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { OAuthParams, isOAuthFlow, buildConsentUrl } from '@/lib/oauthHelpers'
import { validateEmail } from '@/lib/validation'
import { Input, Button, Card, CardHeader } from '@/components/ui'
import { useChallenge } from '@/components/Challenge'
import { useT } from '@/lib/i18n'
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

  const requestCode = async (e: React.FormEvent) => {
    e.preventDefault()
    const err = validateEmail(email)
    if (err) {
      toast.error(err)
      return
    }
    setLoading(true)
    try {
      // Always-generic response server-side (no account enumeration).
      await api.post('/auth/otp/request', { email }, { headers: challenge.headers() })
      setStep('verify')
      toast.success(t('auth.otp.sent'))
    } catch (error: any) {
      toast.error(
        challenge.errorMessage(error) ||
          error.response?.data?.message ||
          t('auth.otp.error.send'),
      )
    } finally {
      challenge.reset()
      setLoading(false)
    }
  }

  const verifyCode = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!/^\d{6}$/.test(code)) {
      toast.error(t('auth.otp.error.format'))
      return
    }
    setLoading(true)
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
        router.push('/account')
      }
    } catch (error: any) {
      toast.error(error.response?.data?.message || t('auth.otp.error.invalid'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <Card>
      <CardHeader
        icon={<KeyRound className="w-8 h-8 text-white" />}
        iconClassName="from-sky-500 to-cyan-600"
        title={step === 'request' ? t('auth.otp.title.request') : t('auth.otp.title.verify')}
        description={
          step === 'request'
            ? t('auth.otp.subtitle.request')
            : t('auth.otp.subtitle.verify', { email })
        }
      />

      {step === 'request' ? (
        <form onSubmit={requestCode} className="space-y-6">
          <Input
            type="email"
            label={t('auth.otp.field.email')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="your@email.com"
            autoComplete="email"
            required
          />
          {challenge.widget}
          <Button
            type="submit"
            loading={loading}
            disabled={!email || challenge.pending}
            icon={<KeyRound className="w-5 h-5" />}
          >
            {loading ? t('auth.otp.cta.sending') : t('auth.otp.cta.send')}
          </Button>
        </form>
      ) : (
        <form onSubmit={verifyCode} className="space-y-6">
          <Input
            type="text"
            label={t('auth.otp.field.code')}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="123456"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            required
          />
          <Button
            type="submit"
            loading={loading}
            disabled={code.length !== 6}
            icon={<KeyRound className="w-5 h-5" />}
          >
            {loading ? t('auth.otp.cta.verifying') : t('auth.otp.cta.verify')}
          </Button>

          <button
            type="button"
            onClick={() => {
              setStep('request')
              setCode('')
            }}
            className="w-full inline-flex items-center justify-center gap-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {t('auth.otp.useDifferent')}
          </button>
        </form>
      )}
    </Card>
  )
}
