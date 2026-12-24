'use client'

import type { ReactNode } from 'react'
import { CheckCircle2, Loader2, MailQuestion, XCircle } from 'lucide-react'
import { Button, Card, CardHeader } from '@/components/ui'

export type MailLinkStatus = 'confirm' | 'loading' | 'done' | 'failed'

interface Props {
  status: MailLinkStatus
  title: string
  body: string
  /** The one button of the `confirm` state. Nothing is sent before it is pressed. */
  cta: string
  loadingLabel: string
  onConfirm: () => void
  /** What follows the text in the `done` and `failed` states. */
  children?: ReactNode
}

/**
 * The page behind a link in a mail. Opening it does nothing: mail scanners
 * and link previews open links too, and must not be able to answer for the
 * person. The request is sent when the button is pressed.
 */
export function MailLinkPage({ status, title, body, cta, loadingLabel, onConfirm, children }: Props) {
  const icon =
    status === 'done' ? (
      <CheckCircle2 className="w-8 h-8 text-white" />
    ) : status === 'failed' ? (
      <XCircle className="w-8 h-8 text-white" />
    ) : status === 'loading' ? (
      <Loader2 className="w-8 h-8 text-white animate-spin" />
    ) : (
      <MailQuestion className="w-8 h-8 text-white" />
    )
  return (
    <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <Card>
          <CardHeader icon={icon} iconClassName="from-gray-600 to-gray-800" title={title} description={body} />
          {(status === 'confirm' || status === 'loading') && (
            <Button type="button" onClick={onConfirm} loading={status === 'loading'}>
              {status === 'loading' ? loadingLabel : cta}
            </Button>
          )}
          {(status === 'done' || status === 'failed') && children}
        </Card>
      </div>
    </div>
  )
}
