'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { authStorage } from '@/lib/authStorage'
import { AppHeader } from '@/components/AppHeader'
import { useT } from '@/lib/i18n'

/**
 * Interactive chrome of the landing: header, hero and the sign-in-aware CTA.
 *
 * Static sections arrive as `children` and stay server components, so the
 * marketing copy is in the served HTML rather than behind hydration.
 *
 * The `client_id` hand-off deliberately reads `window.location.search` in an
 * effect instead of `useSearchParams()`. The hook is a dynamic API: under
 * static prerendering it bails the enclosing Suspense boundary, which is what
 * previously reduced this page to a five-word shell for every crawler. The
 * redirect only ever runs on the client, so the effect is the honest place
 * for it and the page keeps its static prerender.
 */
export function LandingShell({ children }: { children: ReactNode }) {
  const t = useT()
  const router = useRouter()
  const [authenticated, setAuthenticated] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('client_id')) {
      router.push(`/login?${params.toString()}`)
      return
    }
    if (authStorage.getValidToken()) setAuthenticated(true)
  }, [router])

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader
        hideUserMenu={!authenticated}
        user={
          authenticated
            ? { id: '', email: 'You', metadata: { isAdmin: false } }
            : undefined
        }
      />

      <main className="max-w-5xl mx-auto px-6">
        <section className="py-12 sm:pt-20 sm:pb-16 text-center">
          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] text-[11px] text-[var(--text-muted)] mb-6">
            <span className="w-1.5 h-1.5 rounded-full bg-[color:var(--success)]" />
            INITE Identity
          </div>

          <h1 className="text-balance text-3xl sm:text-5xl font-semibold tracking-tight text-[var(--text)] leading-[1.05]">
            {t('landing.title')}
          </h1>
          <p className="mt-5 max-w-xl mx-auto text-base leading-relaxed text-[var(--text-muted)]">
            {t('landing.summary')}
          </p>

          <div className="mt-8 flex items-center justify-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => router.push(authenticated ? '/account' : '/register')}
              className="min-h-11 px-3.5 inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] text-white text-sm font-medium hover:bg-[var(--accent-hover)]"
            >
              {authenticated ? t('landing.account') : t('landing.create')}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <a
              href="/.well-known/openid-configuration"
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-11 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] text-[var(--text)] text-sm font-medium hover:bg-[var(--bg-overlay)]"
            >
              {t('landing.discovery')}
            </a>
            <Link
              href="/login"
              className="min-h-11 px-3.5 inline-flex items-center gap-1.5 rounded-md text-[var(--text-muted)] text-sm hover:text-[var(--text)] hover:bg-[var(--bg-overlay)]"
            >
              {t('landing.signIn')}
            </Link>
          </div>

          <Link href="/docs" className="mt-4 inline-flex min-h-11 items-center text-sm underline underline-offset-4">
            {t('landing.docs')}
          </Link>
          <div className="mt-8 accent-underline" />
        </section>

        {children}
      </main>
    </div>
  )
}
