'use client'

import { Suspense, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { AuthPageFallback } from '@/components/auth-page/shared'
import { MailLinkPage, type MailLinkStatus } from '@/components/MailLinkPage'
import { useT, type TKey } from '@/lib/i18n'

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
      if (data.set_password_token) {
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
      ? t(token ? 'mail.verify.failed.body' : 'mail.verify.missing')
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
