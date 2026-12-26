'use client'

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { LogIn } from 'lucide-react'
import { OAuthParams, buildPassthroughHref } from '@/lib/oauthHelpers'
import { useT, type TKey } from '@/lib/i18n'
import TelegramLogin from '@/components/TelegramLogin'

interface Provider {
  id: string
  displayName: string
}

interface SocialLoginProps {
  oauthParams: OAuthParams
}

// Human-readable copy for the redirect error codes the backend sets on the
// /login URL when a federated callback fails.
const ERROR_COPY: Record<string, TKey> = {
  // An organisation's sign-in named an account that is not connected to it.
  saml_not_connected: 'auth.social.error.samlNotConnected',
  email_conflict: 'auth.social.error.emailConflict',
  federation_failed: 'auth.social.error.failed',
  telegram_failed: 'auth.social.error.telegram',
  // A first sign-in by a provider would open an account, and that is off or held back.
  signup_disabled: 'auth.social.error.signupDisabled',
  signup_limited: 'auth.social.error.signupLimited',
  // A first Telegram sign-in needs the page's verification solved (TelegramLogin).
  challenge_required: 'attach.challenge.required',
}

/**
 * Social login buttons. Fetches the providers the server has configured
 * (/v1/auth/oauth/providers) and links each to the start endpoint, forwarding
 * any in-flight OAuth-authorize params so the flow resumes after the round-trip.
 */
export default function SocialLogin({ oauthParams }: SocialLoginProps) {
  const t = useT()
  const [providers, setProviders] = useState<Provider[]>([])
  const [telegram, setTelegram] = useState(false)
  const searchParams = useSearchParams()
  const error = searchParams.get('federation_error')

  useEffect(() => {
    let cancelled = false
    fetch('/v1/auth/oauth/providers', { credentials: 'include' })
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && Array.isArray(data?.providers)) {
          setProviders(data.providers)
        }
      })
      .catch(() => {
        /* federation not configured — render nothing */
      })
    return () => {
      cancelled = true
    }
  }, [])

  // The shared PASSTHROUGH list: this used to drop nonce, acr_values,
  // resource and ui_locales, so a social sign-in lost the id_token nonce.
  function startHref(providerId: string) {
    return buildPassthroughHref(
      `/v1/auth/oauth/${encodeURIComponent(providerId)}/start`,
      oauthParams,
    )
  }

  const any = providers.length > 0 || telegram

  // Nothing to offer yet: no gap either (TelegramLogin still mounts to ask).
  return (
    <div className={any || error ? 'mt-6' : undefined}>
      {error && (
        <p
          role="alert"
          className="mb-4 text-xs text-[color:var(--danger)] bg-[color:var(--danger)]/10 border border-[color:var(--danger)]/30 rounded-md px-3 py-2"
        >
          {t(ERROR_COPY[error] ?? ERROR_COPY.federation_failed)}
        </p>
      )}

      {any && (
        <div className="flex items-center gap-3 mb-4">
          <span className="h-px flex-1 bg-[var(--border)]" />
          <span className="text-xs text-[var(--text-faint)]">{t('auth.social.or')}</span>
          <span className="h-px flex-1 bg-[var(--border)]" />
        </div>
      )}

      {/* Mounted even before it is known to exist: it asks /bots itself. */}
      <TelegramLogin oauthParams={oauthParams} onAvailable={setTelegram} />

      {providers.length > 0 && (
        <>
          <div className={telegram ? 'space-y-2 mt-2' : 'space-y-2'}>
            {providers.map((p) => (
              <a
                key={p.id}
                href={startHref(p.id)}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-sm font-medium text-[var(--text)] hover:bg-[var(--bg-overlay)] transition-colors"
              >
                <LogIn className="w-4 h-4 text-[var(--text-muted)]" />
                {p.displayName}
              </a>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
