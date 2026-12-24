'use client'

import { ShieldAlert } from 'lucide-react'
import { useT } from '@/lib/i18n'

/**
 * Who is really asking, from the server's record of the client and never
 * from its chosen name: an "unverified" mark for anything that is not one of
 * INITE's own applications, the host the browser will be sent to, and the
 * resource the access is for. Plain text only.
 */
export function ConsentDestination({
  verified,
  redirectHost,
  resource,
}: {
  verified: boolean
  redirectHost: string | null
  resource: string | null
}) {
  const t = useT()
  if (verified && !resource) return null
  return (
    <div className="mt-4 space-y-1 text-left text-xs text-gray-600 dark:text-gray-400" data-testid="consent-destination">
      {!verified && (
        <p className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{t('consent.unverified')}</span>
        </p>
      )}
      {!verified && redirectHost && <p className="break-all">{t('consent.sentTo', { host: redirectHost })}</p>}
      {resource && <p className="break-all">{t('consent.resourceFor', { resource })}</p>}
    </div>
  )
}
