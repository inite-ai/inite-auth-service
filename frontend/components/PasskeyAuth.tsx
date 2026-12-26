'use client'

import { useState, useRef } from 'react'
import { motion } from 'framer-motion'
import { Fingerprint, CheckCircle } from 'lucide-react'
import { startRegistration } from '@simplewebauthn/browser'
import toast from 'react-hot-toast'
import { useRouter } from 'next/navigation'
import { useChallenge } from '@/components/Challenge'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { OAuthParams, isOAuthFlow, buildConsentUrl } from '@/lib/oauthHelpers'
import { goToSecondStep, owesSecondStep } from '@/lib/secondStep'
import { passkeyFailureMessage } from '@/lib/passkey-messages'
import { usePasskeySignIn } from '@/components/passkey/use-passkey-sign-in'
import { Input, Button, Card, CardHeader } from '@/components/ui'

interface PasskeyAuthProps {
  oauthParams: OAuthParams
  initialMode?: 'login' | 'register'
}

export default function PasskeyAuth({ oauthParams, initialMode = 'login' }: PasskeyAuthProps) {
  const [loading, setLoading] = useState(false)
  // login_hint (an invite's address) prefills; the person can still change it.
  const [email, setEmail] = useState(oauthParams.loginHint ?? '')
  const [code, setCode] = useState('')
  const [mode, setMode] = useState<'login' | 'register'>(initialMode)
  // Registration: the email is proven with a one-time code before anything is
  // created, then the passkey is added to the now signed-in account. 'failed'
  // is a signed-in user whose authenticator said no: they may retry or go on.
  const [step, setStep] = useState<'email' | 'code' | 'failed'>('email')
  const challenge = useChallenge('signup', 'email_code')
  const signedInToken = useRef<string | null>(null)
  const router = useRouter()
  // window.location.href for OAuth to force a full reload + session check.
  const proceed = () => {
    if (isOAuthFlow(oauthParams)) {
      window.location.href = buildConsentUrl(oauthParams)
    } else {
      router.push('/account')
    }
  }

  // Sign-in: the passkeys the browser suggests on the address field, and the
  // button (components/passkey/use-passkey-sign-in.ts). After it, the same
  // continuation as every other method: the consent page of the OAuth request
  // in flight, or the account page.
  const passkey = usePasskeySignIn({
    active: mode === 'login',
    onSignedIn: (data) => {
      toast.success('Authenticated successfully!')
      authStorage.save({ accessToken: data.access_token, userId: data.user?.id })
      proceed()
    },
    onError: (message) => toast.error(message),
  })

  const requestCode = async () => {
    if (!email) {
      toast.error('Please enter your email')
      return
    }
    setLoading(true)
    try {
      // Always-generic response server-side: it does not say whether the
      // address already has an account. It does not need to — the code works
      // for both, and an existing account simply gets a passkey added.
      await api.post('/auth/otp/request', { email }, { headers: challenge.headers() })
      setStep('code')
      toast.success('Code sent — check your email')
    } catch (error: any) {
      toast.error(
        challenge.errorMessage(error) || error.response?.data?.message || 'Could not send a code',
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
    toast.success('Passkey added')
    proceed()
  }

  const verifyCodeAndRegister = async () => {
    if (!/^\d{6}$/.test(code)) {
      toast.error('Enter the 6-digit code')
      return
    }
    setLoading(true)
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
      toast.error(error.response?.data?.message || 'Invalid or expired code')
      setLoading(false)
      return
    }
    try {
      await createPasskey(signedInToken.current!)
    } catch (error: any) {
      const message = passkeyFailureMessage(error, 'create')
      if (message) toast.error(message)
      setStep('failed')
    } finally {
      setLoading(false)
    }
  }

  const retryPasskey = async () => {
    if (!signedInToken.current) return
    setLoading(true)
    try {
      await createPasskey(signedInToken.current)
    } catch (error: any) {
      const message = passkeyFailureMessage(error, 'create')
      if (message) toast.error(message)
    } finally {
      setLoading(false)
    }
  }

  const switchMode = () => {
    setMode(mode === 'login' ? 'register' : 'login')
    setStep('email')
    setCode('')
  }

  return (
    <Card>
      <CardHeader
        icon={<Fingerprint className="w-8 h-8 text-white" />}
        iconClassName="from-violet-500 to-purple-600"
        title={mode === 'login' ? 'Sign in with Passkey' : 'Create a passkey'}
        description={mode === 'login'
          ? 'Use your fingerprint, face, or security key'
          : 'Confirm your email with a code, then save a passkey on this device'
        }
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
              label="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="your@email.com"
            />
            <Button onClick={passkey.signIn} loading={passkey.loading} icon={<Fingerprint className="w-5 h-5" />}>
              {passkey.loading ? 'Authenticating...' : 'Sign in with a passkey'}
            </Button>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Your browser offers the passkeys saved for this site. No passkey on this device? Sign in with an email code, then add one in account settings.
            </p>
          </>
        )}

        {mode === 'register' && step === 'email' && (
          <>
            <Input
              type="email"
              name="email"
              autoComplete="email"
              label="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="your@email.com"
              required
            />
            {challenge.widget}
            <Button onClick={requestCode} loading={loading} disabled={!email || challenge.pending} icon={<Fingerprint className="w-5 h-5" />}>
              {loading ? 'Sending…' : 'Send a code'}
            </Button>
          </>
        )}

        {mode === 'register' && step === 'code' && (
          <>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              We sent a 6-digit code to <span className="font-medium">{email}</span>. Enter it, then confirm the passkey on your device.
            </p>
            <Input
              type="text"
              name="one-time-code"
              autoComplete="one-time-code"
              inputMode="numeric"
              label="Code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="123456"
              required
            />
            <Button onClick={verifyCodeAndRegister} loading={loading} disabled={code.length !== 6} icon={<Fingerprint className="w-5 h-5" />}>
              {loading ? 'Creating your passkey…' : 'Confirm and create passkey'}
            </Button>
            <button type="button" onClick={() => setStep('email')} className="text-sm text-gray-500 hover:underline">
              Use a different email
            </button>
          </>
        )}

        {mode === 'register' && step === 'failed' && (
          <>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              You are signed in, but the passkey was not created. Try again, or continue and add one later in account settings.
            </p>
            <Button onClick={retryPasskey} loading={loading} icon={<Fingerprint className="w-5 h-5" />}>
              Try again
            </Button>
            <button type="button" onClick={proceed} className="text-sm text-violet-600 dark:text-violet-400 hover:underline">
              Continue without a passkey
            </button>
          </>
        )}
      </div>

      <div className="mt-6 text-center">
        <button
          onClick={switchMode}
          className="text-sm text-violet-600 dark:text-violet-400 hover:underline"
        >
          {mode === 'login' ? "Don't have a passkey? Create one" : 'Already have a passkey? Sign in'}
        </button>
      </div>

      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="space-y-4"
      >
        <Card variant="success" className="mt-8 p-4">
          <div className="flex items-start gap-3">
            <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-green-800 dark:text-green-200">
                Most Secure Option
              </p>
              <p className="text-xs text-green-700 dark:text-green-300 mt-1">
                Passkeys are phishing-resistant and don't require passwords.
              </p>
            </div>
          </div>
        </Card>
        
        <p className="text-xs text-center text-gray-500 dark:text-gray-500">
          On Safari/iOS: Select "This Device" to use Touch ID or Face ID
        </p>
      </motion.div>
    </Card>
  )
}
