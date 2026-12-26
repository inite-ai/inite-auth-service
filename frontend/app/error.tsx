'use client'

import { useEffect } from 'react'
import { BRAND } from '@/lib/brand'
import { useT } from '@/lib/i18n'

/**
 * A page of this site that threw while rendering. Says so in the reader's
 * language and offers the retry Next.js provides; the digest is what the
 * server logged it under.
 */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT()
  useEffect(() => {
    console.error(error)
  }, [error])
  return (
    <main className="min-h-screen bg-[var(--bg)] flex items-center justify-center p-4">
      <div className="max-w-md w-full text-center">
        <h1 className="text-[28px] leading-tight font-semibold text-[var(--text)] tracking-tight">
          {t('page.error.title')}
        </h1>
        <p role="alert" className="mt-2 text-sm text-[var(--text-muted)]">
          {t('page.error.body', { support: BRAND.contactEmail })}
        </p>
        {error.digest && (
          <p className="mt-2 text-xs font-mono text-[var(--text-muted)]">
            {t('page.error.reference', { id: error.digest })}
          </p>
        )}
        <div className="mt-8 flex flex-col gap-3">
          <button
            type="button"
            onClick={reset}
            className="inline-flex h-10 items-center justify-center rounded-md bg-[var(--accent)] px-4 text-sm font-medium text-white hover:bg-[var(--accent-hover)]"
          >
            {t('page.error.retry')}
          </button>
          <a
            href="/login"
            className="inline-flex h-10 items-center justify-center rounded-md border border-[var(--border-strong)] px-4 text-sm font-medium text-[var(--text)] hover:bg-[var(--bg-overlay)]"
          >
            {t('page.notFound.signIn')}
          </a>
        </div>
      </div>
    </main>
  )
}
