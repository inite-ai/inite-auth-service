'use client'

import { useState } from 'react'
import { motion } from 'framer-motion'
import { Lock } from 'lucide-react'
import toast from 'react-hot-toast'
import { useRouter } from 'next/navigation'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { afterSignInPath } from '@/lib/return-to'
import {
  OAuthParams,
  isOAuthFlow,
  buildConsentUrl,
  buildPassthroughHref,
} from '@/lib/oauthHelpers'
import { validateEmail, validatePassword } from '@/lib/validation'
import { useT } from '@/lib/i18n'
import SignupSent from '@/components/SignupSent'
import { useChallenge } from '@/components/Challenge'
import { Input, Button, Card, CardHeader, FormError } from '@/components/ui'
import { problemOfError } from '@/lib/problem'
import { goToSecondStep, owesSecondStep } from '@/lib/secondStep'

interface PasswordAuthProps {
  oauthParams: OAuthParams
  initialMode?: 'login' | 'register'
}

export default function PasswordAuth({ oauthParams, initialMode = 'login' }: PasswordAuthProps) {
  const t = useT()
  const [loading, setLoading] = useState(false)
  // login_hint (an invite's address) prefills; the person can still change it.
  const [email, setEmail] = useState(oauthParams.loginHint ?? '')
  const [emailTouched, setEmailTouched] = useState(false)
  const [password, setPassword] = useState('')
  const [passwordTouched, setPasswordTouched] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [mode, setMode] = useState<'login' | 'register'>(initialMode)
  const [name, setName] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const router = useRouter()
  // A sign-up is always covered when the challenge is on; a sign-in only in its `all` mode.
  const challenge = useChallenge(
    mode === 'register' ? 'signup' : 'signin',
    mode === 'register' ? 'signup' : 'login',
  )

  const emailKey = emailTouched ? validateEmail(email) : null
  const passwordKey = passwordTouched && mode === 'register' ? validatePassword(password) : null
  const emailError = emailKey ? t(emailKey) : null
  const passwordError = passwordKey ? t(passwordKey) : null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    // What is wrong is said under the field it is about.
    const eErr = validateEmail(email)
    const pErr = mode === 'register' ? validatePassword(password) : null
    if (eErr || pErr) {
      setEmailTouched(true)
      setPasswordTouched(true)
      return
    }

    setLoading(true)
    setFormError(null)
    try {
      const endpoint = mode === 'login' 
        ? '/auth/password/login' 
        : '/auth/password/register'
      
      const payload = mode === 'login'
        ? { email, password }
        : { email, password, name: name.trim() || undefined }

      // The API client sends the session cookie either way (lib/api.ts).
      const { data } = await api.post(endpoint, payload, { headers: challenge.headers() })

      // A sign-up is answered the same for a new and a taken address, with
      // no session: the next step is the link in the mail.
      if (mode === 'register') {
        setSentTo(email)
        return
      }

      // Two-step sign-in: no token yet, the code is asked for on its own page.
      if (owesSecondStep(data)) return goToSecondStep()

      toast.success(t('auth.password.success.login'))

      // Save auth data
      authStorage.save({
        accessToken: data.access_token,
        userId: data.user?.id,
      })

      // Redirect based on flow
      // Use window.location.href for OAuth to ensure full page reload and session check
      if (isOAuthFlow(oauthParams)) {
        // Small delay to ensure session is saved on server
        setTimeout(() => {
          window.location.href = buildConsentUrl(oauthParams)
        }, 100)
      } else {
        router.push(afterSignInPath())
      }
    } catch (error: any) {
      // The refusal's own sentence, in the language of the page (lib/api.ts);
      // without an answer from the server, that the request did not arrive.
      setFormError(
        challenge.errorMessage(error) || error?.response?.data?.message || t('error.network'),
      )
    } finally {
      challenge.reset()
      setLoading(false)
    }
  }

  if (sentTo) return <SignupSent email={sentTo} oauthParams={oauthParams} />

  return (
    <Card>
      <CardHeader
        icon={<Lock className="w-4 h-4" aria-hidden="true" />}
        title={
          mode === 'login'
            ? t('auth.password.title.login')
            : t('auth.password.title.register')
        }
        description={
          mode === 'login'
            ? t('auth.password.subtitle.login')
            : t('auth.password.subtitle.register')
        }
      />

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {mode === 'register' && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
          >
            <Input
              type="text"
              name="name"
              label={t('common.name')}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('form.name.placeholder')}
              autoComplete="name"
            />
          </motion.div>
        )}

        <Input
          type="email"
          name={mode === 'login' ? 'username' : 'email'}
          label={t('common.email')}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onBlur={() => setEmailTouched(true)}
          placeholder="you@example.com"
          // `username` is what a password manager pairs the saved password with.
          autoComplete={mode === 'login' ? 'username' : 'email'}
          required
          error={emailError ?? undefined}
        />

        <Input
          type={showPassword ? 'text' : 'password'}
          name="password"
          label={t('common.password')}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onBlur={() => setPasswordTouched(true)}
          placeholder="••••••••"
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          required
          showPasswordToggle
          isPasswordVisible={showPassword}
          onPasswordToggle={() => setShowPassword(!showPassword)}
          error={passwordError ?? undefined}
          helper={mode === 'register' ? t('validation.password.rule') : undefined}
        />

        {mode === 'login' && (
          <div className="text-right -mt-2">
            {/* Carries the OAuth params (and the email typed so far) so the
                reset can return the person to the app that sent them. */}
            <a
              href={buildPassthroughHref('/reset-password', {
                ...oauthParams,
                loginHint: email || oauthParams.loginHint,
              })}
              className="text-xs text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
            >
              {t('auth.password.forgot')}
            </a>
          </div>
        )}

        {challenge.widget}

        <FormError message={formError} />

        <Button
          type="submit"
          loading={loading}
          disabled={!email || !password || challenge.pending}
          icon={<Lock className="w-4 h-4" aria-hidden="true" />}
          className="mt-6"
        >
          {loading
            ? mode === 'login'
              ? t('auth.password.cta.loading.login')
              : t('auth.password.cta.loading.register')
            : mode === 'login'
              ? t('auth.password.cta.login')
              : t('auth.password.cta.register')}
        </Button>
      </form>

      <div className="mt-6 text-center">
        <button
          type="button"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login')
            setFormError(null)
          }}
          className="text-sm text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
        >
          {mode === 'login'
            ? t('auth.password.switch.toRegister')
            : t('auth.password.switch.toLogin')}
        </button>
      </div>

      <Card variant="warning" className="mt-8 p-4">
        <p className="text-xs text-yellow-800 dark:text-yellow-200">
          ⚠️ {t('auth.password.warning')}
        </p>
      </Card>
    </Card>
  )
}
