'use client'

import { Suspense, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { AuthPageFallback } from '@/components/auth-page/shared'
import { MailLinkPage, type MailLinkStatus } from '@/components/MailLinkPage'
import { useT, type TKey } from '@/lib/i18n'
import { attachReturnHref } from '@/lib/emailAttach'

interface Verified {
  credentials_kept?: boolean
  set_password_token?: string
}

const linkClass = 'block text-center text-sm text-blue-600 dark:text-blue-400 hover:underline'

function VerifyEmailContent() {
  const t = useT()
  const params = useSearchParams()
  const token = params.get('token')
  const isChange = params.get('type') === 'change'
  // A first address for an account created without one (app/attach-email).
  const isAttach = params.get('type') === 'attach'
  const [status, setStatus] = useState<MailLinkStatus>(token ? 'confirm' : 'failed')
  const [next, setNext] = useState<{ href: string; label: TKey; text: TKey } | null>(null)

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
      if (!response.ok) throw new Error('verify failed')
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
      ? t('mail.verify.failed.title')
      : t('mail.verify.title')
  const body = done
    ? t(next.text)
    : status === 'failed'
      ? t(!token ? 'mail.verify.missing' : isAttach ? 'mail.verify.failed.attach' : 'mail.verify.failed.body')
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
      <a href={done ? next.href : '/login'} className={linkClass}>
        {t(done ? next.label : 'mail.verify.signIn')}
      </a>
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
