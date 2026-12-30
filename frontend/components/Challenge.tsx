'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  CHALLENGE_HEADER,
  challengeConfig,
  challengeErrorCode,
  loadTurnstile,
  type ChallengeScope,
} from '@/lib/challenge'
import { useLocale } from '@/lib/i18n'

type Phase = 'checking' | 'off' | 'loading' | 'ready' | 'solved' | 'failed'

export interface Challenge {
  /** The widget, or nothing when the server asks for no challenge on this form. */
  widget: ReactNode
  /** True while the form must not be sent: the challenge applies and is not solved. */
  pending: boolean
  /** The header to send with the request; empty when no challenge applies. */
  headers: () => Record<string, string>
  /** After every request: a token is good for one request, so a new one is asked. */
  reset: () => void
  /** The message for a challenge refusal from the server, or null for any other error. */
  errorMessage: (error: unknown) => string | null
}

/**
 * The verification challenge of one form. With the setting off (the
 * default) it renders nothing, sends nothing and loads nothing from
 * Cloudflare. `scope` says which kind of form this is; `action` names the
 * form for the server, which checks the token was solved for it.
 */
export function useChallenge(scope: ChallengeScope, action: string): Challenge {
  const { t, locale } = useLocale()
  const [phase, setPhase] = useState<Phase>('checking')
  const [siteKey, setSiteKey] = useState<string | null>(null)
  const [token, setToken] = useState<string | null>(null)
  // State, not a ref: a form step that leaves and comes back mounts a new
  // element, and the widget is rendered into it again.
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const widgetId = useRef<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    void challengeConfig().then((config) => {
      if (!live) return
      const applies = config.enabled && Boolean(config.siteKey) && (config.protects ?? []).includes(scope)
      setSiteKey(applies ? (config.siteKey ?? null) : null)
      setToken(null)
      setPhase(applies ? 'loading' : 'off')
    })
    return () => {
      live = false
    }
  }, [scope])

  useEffect(() => {
    if (!siteKey || !box) return
    let live = true
    setToken(null)
    setPhase('loading')
    loadTurnstile()
      .then((turnstile) => {
        if (!live) return
        widgetId.current = turnstile.render(box, {
          sitekey: siteKey,
          action,
          language: locale,
          // The pages follow the system's colour scheme, and so does the widget.
          theme: 'auto',
          // Flexible has a 300px minimum. Reserve a little space for the
          // browser controls on small phones without scaling the iframe.
          size: box.clientWidth < 320 ? 'compact' : 'flexible',
          callback: (value: string) => {
            setToken(value)
            setPhase('solved')
          },
          'expired-callback': () => {
            setToken(null)
            setPhase('ready')
          },
          'timeout-callback': () => {
            setToken(null)
            setPhase('ready')
          },
          'error-callback': () => {
            setToken(null)
            setPhase('failed')
            // Handled here: the message below offers the retry.
            return true
          },
        })
        setPhase('ready')
      })
      .catch(() => live && setPhase('failed'))
    return () => {
      live = false
      if (widgetId.current) window.turnstile?.remove(widgetId.current)
      widgetId.current = null
    }
  }, [siteKey, box, action, locale, attempt])

  const reset = useCallback(() => {
    if (!siteKey) return
    setToken(null)
    if (widgetId.current && window.turnstile) {
      window.turnstile.reset(widgetId.current)
      setPhase('ready')
    }
  }, [siteKey])

  const retry = useCallback(() => {
    if (widgetId.current && window.turnstile) reset()
    // The script itself did not load: ask for it again.
    else setAttempt((n) => n + 1)
  }, [reset])

  const headers = useCallback(
    (): Record<string, string> => (token ? { [CHALLENGE_HEADER]: token } : {}),
    [token],
  )

  const errorMessage = useCallback(
    (error: unknown): string | null => {
      const code = challengeErrorCode(error)
      if (code === 'challenge_failed') return t('auth.challenge.error.failed')
      if (code === 'challenge_unavailable') return t('auth.challenge.error.unavailable')
      return null
    },
    [t],
  )

  const widget =
    phase === 'off' || phase === 'checking' ? null : (
      <div className="space-y-2" data-testid="challenge" data-challenge-state={phase}>
        <div ref={setBox} className="min-h-[65px]" aria-label={t('auth.challenge.label')} />
        {phase === 'failed' && (
          <p role="alert" className="text-sm text-[color:var(--danger)]">
            {t('auth.challenge.error.widget')}{' '}
            <button type="button" onClick={retry} className="underline min-h-[24px]">
              {t('auth.challenge.retry')}
            </button>
          </p>
        )}
      </div>
    )

  return {
    widget,
    pending: phase !== 'off' && !token,
    headers,
    reset,
    errorMessage,
  }
}
