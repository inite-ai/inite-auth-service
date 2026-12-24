'use client'

import { Suspense, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { AuthPageFallback } from '@/components/auth-page/shared'
import { MailLinkPage, type MailLinkStatus } from '@/components/MailLinkPage'
import { useT } from '@/lib/i18n'

function NotMeContent() {
  const t = useT()
  const token = useSearchParams().get('token')
  const [status, setStatus] = useState<MailLinkStatus>(token ? 'confirm' : 'failed')

  // Sent on the click, never on load (components/MailLinkPage.tsx).
  const confirm = async () => {
    setStatus('loading')
    try {
      const response = await fetch('/v1/auth/mail/not-me', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      setStatus(response.ok ? 'done' : 'failed')
    } catch {
      setStatus('failed')
    }
  }

  const title =
    status === 'done'
      ? t('mail.notMe.done.title')
      : status === 'failed'
        ? t('mail.notMe.failed.title')
        : t('mail.notMe.title')
  const body =
    status === 'done'
      ? t('mail.notMe.done.body')
      : status === 'failed'
        ? t(token ? 'mail.notMe.failed.body' : 'mail.notMe.missing')
        : t('mail.notMe.body')

  return (
    <MailLinkPage
      status={status}
      title={title}
      body={body}
      cta={t('mail.notMe.cta')}
      loadingLabel={t('mail.notMe.loading')}
      onConfirm={confirm}
    />
  )
}

export default function NotMePage() {
  return (
    <Suspense fallback={<AuthPageFallback />}>
      <NotMeContent />
    </Suspense>
  )
}
