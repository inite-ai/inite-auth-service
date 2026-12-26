'use client'

import { Suspense, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { AuthPageFallback } from '@/components/auth-page/shared'
import { MailLinkPage, type MailLinkStatus } from '@/components/MailLinkPage'
import { useT, type TKey } from '@/lib/i18n'
import { attachReturnHref } from '@/lib/emailAttach'
import { problemOf } from '@/lib/problem'
import { AFTER_LOGIN_KEY } from '@/components/account/wallet-approve/use-site-approval'

interface Verified {
  credentials_kept?: boolean
  set_password_token?: string
}

const linkClass = 'block text-center text-sm text-blue-600 dark:text-blue-400 hover:underline'

function failedBody(hasToken: boolean, isAttach: boolean, needsSignIn: boolean): TKey {
  if (!hasToken) return 'mail.verify.missing'
  if (isAttach) return 'mail.verify.failed.attach'
  return needsSignIn ? 'mail.verify.signInFirst.body' : 'mail.verify.failed.body'
}

function VerifyEmailContent() {
  const t = useT()
  const params = useSearchParams()
  const token = params.get('token')
  const isChange = params.get('type') === 'change'
  // A first address for an account created without one (app/attach-email).
  const isAttach = params.get('type') === 'attach'
  const [status, setStatus] = useState<MailLinkStatus>(token ? 'confirm' : 'failed')
  const [next, setNext] = useState<{ href: string; label: TKey; text: TKey } | null>(null)
  // The change completes only in a browser signed in to the account that
  // asked for it; the link is still good after the sign-in.
  const [needsSignIn, setNeedsSignIn] = useState(false)

  // Signing in lands on /account, which sends the person back here. The
  // token goes through this tab's own storage: never into the sign-in URL.
  const rememberLink = () => {
    try {
      sessionStorage.setItem(AFTER_LOGIN_KEY, `/verify-email?token=${encodeURIComponent(token ?? '')}&type=change`)
    } catch {
      // storage off: the person opens the link from the mail again
    }
  }

  // Sent on the click, never on load (components/MailLinkPage.tsx).
  const confirm = async () => {
    setStatus('loading')
    try {
      const response = await fetch('/v1/auth/identity/email/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ token }),
      })
      if (!response.ok) {
        const refused = problemOf(await response.json().catch(() => null))
        setNeedsSignIn(isChange && response.status === 401 && refused.code === 'unauthenticated')
        throw new Error('verify failed')
      }
      const data = (await response.json()) as Verified
      // The tab the sign-up was sent from still holds the application the
      // person was going to; this one continues at the plain pages.
      if (isAttach) {
        // Confirmed in the browser that is signed in: on to where the person
        // was going, which the step remembered.
        setNext({ href: attachReturnHref(), label: 'mail.verify.continue', text: 'mail.verify.done.attached' })
      } else if (data.set_password_token) {
        setNext({
          href: `/reset-password?token=${encodeURIComponent(data.set_password_token)}`,
          label: 'mail.verify.setPassword',
          text: 'mail.verify.done.setPassword',
        })
      } else {
        setNext({
          href: '/login',
          label: 'mail.verify.signIn',
          text: isChange ? 'mail.verify.done.changed' : 'mail.verify.done.kept',
        })
      }
      setStatus('done')
    } catch {
      setStatus('failed')
    }
  }

  const done = status === 'done' && next
  const title = done
    ? t('mail.verify.done.title')
    : status === 'failed'
      ? t(needsSignIn ? 'mail.verify.signInFirst.title' : 'mail.verify.failed.title')
      : t('mail.verify.title')
  const body = done
    ? t(next.text)
    : status === 'failed'
      ? t(failedBody(!!token, isAttach, needsSignIn))
      : t('mail.verify.body')

  return (
    <MailLinkPage
      status={status}
      title={title}
      body={body}
      cta={t('mail.verify.cta')}
      loadingLabel={t('mail.verify.loading')}
      onConfirm={confirm}
    >
      {done ? (
        <a href={next.href} className={linkClass}>
          {t(next.label)}
        </a>
      ) : needsSignIn ? (
        // `account=login` shows the sign-in form whatever this browser is signed in to.
        <a href="/login?account=login" onClick={rememberLink} className={linkClass}>
          {t('mail.verify.signIn')}
        </a>
      ) : (
        <a href="/login" className={linkClass}>
          {t('mail.verify.signIn')}
        </a>
      )}
    </MailLinkPage>
  )
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<AuthPageFallback />}>
      <VerifyEmailContent />
    </Suspense>
  )
}
