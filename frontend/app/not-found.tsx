'use client'

import Link from 'next/link'
import { AppHeader } from '@/components/AppHeader'
import { useT } from '@/lib/i18n'

/** An address this site has no page for: says so in the reader's language, with the ways on. */
export default function NotFound() {
  const t = useT()
  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader hideUserMenu />
      <main className="max-w-md mx-auto px-4 py-16 text-center">
        <p className="text-sm font-mono text-[var(--text-muted)]">404</p>
        <h1 className="mt-2 text-[28px] leading-tight font-semibold text-[var(--text)] tracking-tight">
          {t('page.notFound.title')}
        </h1>
        <p className="mt-2 text-sm text-[var(--text-muted)]">{t('page.notFound.body')}</p>
        <div className="mt-8 flex flex-col gap-3">
          <Link
            href="/login"
            className="inline-flex h-10 items-center justify-center rounded-md bg-[var(--accent)] px-4 text-sm font-medium text-white hover:bg-[var(--accent-hover)]"
          >
            {t('page.notFound.signIn')}
          </Link>
          <Link
            href="/account"
            className="inline-flex h-10 items-center justify-center rounded-md border border-[var(--border-strong)] px-4 text-sm font-medium text-[var(--text)] hover:bg-[var(--bg-overlay)]"
          >
            {t('page.notFound.account')}
          </Link>
        </div>
      </main>
    </div>
  )
}
