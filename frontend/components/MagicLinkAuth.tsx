'use client'

import { useState } from 'react'
import { motion } from 'framer-motion'
import { Mail, CheckCircle } from 'lucide-react'
import toast from 'react-hot-toast'
import api from '@/lib/api'
import { OAuthParams } from '@/lib/oauthHelpers'
import { validateEmail } from '@/lib/validation'
import { useChallenge } from '@/components/Challenge'
import { useCooldown } from '@/lib/use-cooldown'
import { useT } from '@/lib/i18n'
import { Input, Button, Card, CardHeader, FormError } from '@/components/ui'

interface MagicLinkAuthProps {
  oauthParams: OAuthParams
}

export default function MagicLinkAuth({ oauthParams }: MagicLinkAuthProps) {
  const t = useT()
  const challenge = useChallenge('signup', 'magic_link')
  const [loading, setLoading] = useState(false)
  // login_hint (an invite's address) prefills; the person can still change it.
  const [email, setEmail] = useState(oauthParams.loginHint ?? '')
  const [emailTouched, setEmailTouched] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const resend = useCooldown()

  const emailKey = emailTouched ? validateEmail(email) : null

  /** Send the link: the first one, or another to the same address. */
  const send = async (again: boolean) => {
    if (validateEmail(email)) {
      setEmailTouched(true)
      return
    }

    setLoading(true)
    setError(null)
    try {
      // Include OAuth params so magic link can continue the flow
      await api.post(
        '/auth/email/send-magic-link',
        { email, oauthParams: oauthParams.clientId ? oauthParams : undefined },
        { headers: challenge.headers() },
      )
      setSent(true)
      resend.start()
      toast.success(t(again ? 'auth.resend.sent' : 'auth.magic.success'))
    } catch (error: any) {
      setError(
        challenge.errorMessage(error) || error.response?.data?.message || t('error.network'),
      )
    } finally {
      challenge.reset()
      setLoading(false)
    }
  }

  if (sent) {
    return (
      <Card>
        <motion.div
          initial={{ scale: 0.96, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.2 }}
          className="text-center"
        >
          <div className="w-16 h-16 bg-gradient-to-br from-green-500 to-emerald-500 rounded-full flex items-center justify-center mx-auto mb-4">
            <CheckCircle className="w-8 h-8 text-white" aria-hidden="true" />
          </div>
          <h2 className="text-2xl font-bold text-[var(--text)] mb-2">
            {t('auth.magic.sent.title')}
          </h2>
          <p className="text-[var(--text-muted)] mb-2">
            {t('auth.magic.sent.subtitle')}
          </p>
          <p className="text-lg font-semibold text-[var(--text)] mb-6 break-all">
            {email}
          </p>
          <Card variant="warning" className="p-4 mb-6">
            <p className="text-sm text-yellow-800 dark:text-yellow-200">
              {t('auth.magic.sent.expiry')}
            </p>
          </Card>
          {/* Shown only when it applies: the challenge is asked for again before another send. */}
          {challenge.widget}
          <FormError message={error} className="mb-4 text-left" />
          <div className="flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={() => void send(true)}
              disabled={loading || resend.left > 0 || challenge.pending}
              className="text-sm text-[var(--accent)] hover:text-[var(--accent-hover)] disabled:text-[var(--text-faint)] disabled:cursor-not-allowed"
            >
              {resend.left > 0 ? t('auth.resend.wait', { seconds: resend.left }) : t('auth.resend.link')}
            </button>
            <button
              type="button"
              onClick={() => {
                setSent(false)
                setEmail('')
                setEmailTouched(false)
                setError(null)
              }}
              className="text-sm text-[var(--text-muted)] hover:text-[var(--text)] hover:underline"
            >
              {t('auth.magic.sent.useDifferent')}
            </button>
          </div>
        </motion.div>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader
        icon={<Mail className="w-4 h-4" aria-hidden="true" />}
        title={t('auth.magic.title')}
        description={t('auth.magic.subtitle')}
      />

      <form
        onSubmit={(e) => {
          e.preventDefault()
          void send(false)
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
          onBlur={() => setEmailTouched(true)}
          placeholder="you@example.com"
          autoComplete="email"
          required
          error={emailKey ? t(emailKey) : undefined}
        />

        {challenge.widget}

        <FormError message={error} />

        <Button
          type="submit"
          loading={loading}
          disabled={!email || challenge.pending}
          icon={<Mail className="w-4 h-4" aria-hidden="true" />}
        >
          {loading ? t('auth.magic.cta.sending') : t('auth.magic.cta.send')}
        </Button>
      </form>

      <Card variant="info" className="mt-8 p-4">
        <h4 className="text-sm font-semibold text-purple-900 dark:text-purple-100 mb-2">
          {t('auth.magic.howItWorks.title')}
        </h4>
        <ol className="text-xs text-purple-700 dark:text-purple-300 space-y-1 list-decimal list-inside">
          <li>{t('auth.magic.howItWorks.1')}</li>
          <li>{t('auth.magic.howItWorks.2')}</li>
          <li>{t('auth.magic.howItWorks.3')}</li>
          <li>{t('auth.magic.howItWorks.4')}</li>
        </ol>
      </Card>
    </Card>
  )
}
