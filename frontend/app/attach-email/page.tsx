'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Mail, MailCheck } from 'lucide-react'
import { AppHeader } from '@/components/AppHeader'
import { AuthPageFallback, switchAccountHref } from '@/components/auth-page/shared'
import { useChallenge } from '@/components/Challenge'
import { Button, Card, CardHeader, Input } from '@/components/ui'
import { authStorage } from '@/lib/authStorage'
import { AttachError, attachStatus, rememberAttachReturn, requestAttach } from '@/lib/emailAttach'
import { buildConsentUrl, buildLoginUrl, extractOAuthParams, isOAuthFlow } from '@/lib/oauthHelpers'
import { useT } from '@/lib/i18n'

const POLL_MS = 4000
const linkClass = 'text-blue-600 dark:text-blue-400 hover:underline'

/** A fresh first-party token from the browser session, or null. */
async function sessionToken(): Promise<string | null> {
  const stored = authStorage.getValidToken()
  if (stored) return stored
  try {
    const data = await fetch('/v1/auth/session/me', { credentials: 'include' }).then((r) => r.json())
    if (!data.authenticated || !data.access_token) return null
    authStorage.save({ accessToken: data.access_token, userId: data.user?.id })
    return data.access_token as string
  } catch {
    return null
  }
}

/**
 * The step between a sign-in that created an account without an e-mail
 * address (wallet, Telegram) and the application the person was going to:
 * type an address, follow the link mailed to it in this browser, and the
 * sign-in request continues. The server decides whether the step applies
 * and answers the same whether or not the address could be used.
 */
function AttachEmailContent() {
  const t = useT()
  const router = useRouter()
  const searchParams = useSearchParams()
  const [oauthParams] = useState(() => extractOAuthParams(searchParams))
  const [phase, setPhase] = useState<'checking' | 'form' | 'sent'>('checking')
  const [email, setEmail] = useState('')
  const [sentTo, setSentTo] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const challenge = useChallenge('signup', 'email_attach')

  const goOn = useCallback(() => {
    // A new token: the stored one still says the account has no address.
    authStorage.clear()
    if (isOAuthFlow(oauthParams)) window.location.href = buildConsentUrl(oauthParams)
    else router.push('/account')
  }, [oauthParams, router])

  useEffect(() => {
    let live = true
    void (async () => {
      const token = await sessionToken()
      if (!live) return
      if (!token) return router.push(buildLoginUrl(oauthParams))
      const status = await attachStatus(token)
      if (!live) return
      // Nothing to add (or the answer cannot be read): on with the sign-in.
      if (!status?.required) return goOn()
      rememberAttachReturn(isOAuthFlow(oauthParams) ? window.location.search : '')
      if (status.pendingEmail) {
        setSentTo(status.pendingEmail)
        setPhase('sent')
      } else setPhase('form')
    })()
    return () => {
      live = false
    }
  }, [oauthParams, router, goOn])

  // While the mail is out: the link is followed in another tab of this
  // browser, and this one continues as soon as the server says it is done.
  useEffect(() => {
    if (phase !== 'sent') return
    const timer = window.setInterval(async () => {
      const token = await sessionToken()
      const status = token ? await attachStatus(token) : null
      if (status && !status.required) goOn()
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [phase, goOn])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setLoading(true)
    try {
      const token = await sessionToken()
      if (!token) return router.push(buildLoginUrl(oauthParams))
      await requestAttach(token, email.trim(), challenge.headers())
      setSentTo(email.trim())
      setPhase('sent')
    } catch (err: unknown) {
      const refusal = err instanceof AttachError ? err : null
      setError(
        challenge.errorMessage(refusal ? { body: refusal.body } : err) ??
          t(refusal?.status === 429 ? 'attach.error.later' : refusal?.status === 400 ? 'attach.error.refused' : 'attach.error.failed'),
      )
    } finally {
      challenge.reset()
      setLoading(false)
    }
  }

  if (phase === 'checking') return <AuthPageFallback />

  const otherAccount = (
    <p className="mt-6 text-center text-sm text-[var(--text-muted)]">
      {t('attach.other.text')}{' '}
      <a href={switchAccountHref('login', oauthParams)} className={linkClass}>
        {t('attach.other.link')}
      </a>
    </p>
  )

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader hideUserMenu />
      <main className="max-w-md mx-auto px-4 py-12 sm:py-16">
        {phase === 'sent' ? (
          <Card>
            <CardHeader
              icon={<MailCheck className="w-8 h-8 text-white" />}
              iconClassName="from-gray-600 to-gray-800"
              title={t('attach.sent.title')}
              description={t('attach.sent.body', { email: sentTo })}
            />
            <p role="status" className="text-center text-sm text-[var(--text-muted)]">
              {t('attach.sent.waiting')}
            </p>
            <p className="mt-4 text-center text-sm">
              <button type="button" onClick={() => setPhase('form')} className={linkClass}>
                {t('attach.sent.again')}
              </button>
            </p>
          </Card>
        ) : (
          <Card>
            <CardHeader
              icon={<Mail className="w-8 h-8 text-white" />}
              iconClassName="from-gray-600 to-gray-800"
              title={t('attach.title')}
              description={t('attach.body')}
            />
            <form onSubmit={submit} className="space-y-4" noValidate>
              <Input
                type="email"
                label={t('attach.email.label')}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                required
                error={error ?? undefined}
              />
              {challenge.widget}
              <Button type="submit" loading={loading} disabled={!email.includes('@') || challenge.pending}>
                {t(loading ? 'attach.cta.loading' : 'attach.cta')}
              </Button>
            </form>
          </Card>
        )}
        {otherAccount}
      </main>
    </div>
  )
}

export default function AttachEmailPage() {
  return (
    <Suspense fallback={<AuthPageFallback />}>
      <AttachEmailContent />
    </Suspense>
  )
}
