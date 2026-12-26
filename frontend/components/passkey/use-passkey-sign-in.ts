'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  WebAuthnAbortService,
} from '@simplewebauthn/browser'
import api from '@/lib/api'
import { goToSecondStep, owesSecondStep } from '@/lib/secondStep'
import { isPasskeyAbort, passkeyFailureMessage } from '@/lib/passkey-messages'

type Assertion = Awaited<ReturnType<typeof startAuthentication>>
type Options = Parameters<typeof startAuthentication>[0]['optionsJSON']

export interface SignedIn {
  access_token: string
  user?: { id?: string }
}

/**
 * The server keeps a challenge for five minutes. A request that has been
 * waiting in the address field's suggestions is replaced by one with a new
 * challenge before that, so picking a passkey after a long look at the page
 * still signs in.
 */
const REARM_MS = 4 * 60 * 1000
/**
 * After this many suggested passkeys in a row were refused by the server the
 * suggestions are not offered again on this page: an authenticator that
 * answers without anybody choosing would otherwise be asked without end.
 */
const REFUSALS_BEFORE_STOPPING = 3

/**
 * Passkey sign-in on the login page: the request that waits in the browser's
 * suggestions for the address field (conditional mediation), and the one the
 * button starts. Only one WebAuthn request can be open at a time, so each
 * start replaces the other; the suggestions come back when the button's
 * prompt is closed.
 *
 * The challenge is never sent back by the page: the server stored it when it
 * issued the options and reads it from the signed assertion.
 */
export function usePasskeySignIn(input: {
  active: boolean
  onSignedIn: (data: SignedIn) => void
  onError: (message: string) => void
}) {
  const [loading, setLoading] = useState(false)
  const handlers = useRef(input)
  handlers.current = input
  // Each start takes a number; a request that finds a later one has been replaced.
  const turn = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refusals = useRef(0)

  const finish = useCallback(async (response: Assertion) => {
    const { data } = await api.post<SignedIn>('/auth/passkey/authentication/verify', { response })
    // A passkey that did not verify its holder is one factor: an account with
    // two-step sign-in goes on to its code.
    if (owesSecondStep(data)) return goToSecondStep()
    handlers.current.onSignedIn(data)
  }, [])

  const report = useCallback((error: unknown) => {
    const message = passkeyFailureMessage(error, 'signin')
    if (message) handlers.current.onError(message)
  }, [])

  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }

  /** Put a request behind the address field's suggestions, where the browser supports it. */
  const arm = useCallback(async () => {
    const mine = ++turn.current
    stopTimer()
    try {
      if (!(await browserSupportsWebAuthnAutofill())) return
      if (mine !== turn.current) return
      const { data: options } = await api.post<Options>('/auth/passkey/authentication/options', {})
      if (mine !== turn.current) return
      timer.current = setTimeout(() => void arm(), REARM_MS)
      const response = await startAuthentication({ optionsJSON: options, useBrowserAutofill: true })
      if (mine !== turn.current) return
      stopTimer()
      setLoading(true)
      try {
        await finish(response)
      } catch (error) {
        // A passkey was picked and refused: say why, and offer the suggestions again.
        report(error)
        refusals.current += 1
        if (mine === turn.current && refusals.current < REFUSALS_BEFORE_STOPPING) void arm()
      } finally {
        setLoading(false)
      }
    } catch (error) {
      // Replaced by the button or by a newer request, or the browser has
      // nothing to wait with. The button still works; nothing to say.
      if (!isPasskeyAbort(error)) console.debug('Passkey suggestions ended:', error)
    }
  }, [finish, report])

  useEffect(() => {
    if (!input.active) return
    void arm()
    return () => {
      turn.current++
      stopTimer()
      WebAuthnAbortService.cancelCeremony()
    }
  }, [input.active, arm])

  /** The button: the browser's own passkey prompt. */
  const signIn = useCallback(async () => {
    const mine = ++turn.current
    stopTimer()
    setLoading(true)
    try {
      const { data: options } = await api.post<Options>('/auth/passkey/authentication/options', {})
      const response = await startAuthentication({ optionsJSON: options })
      await finish(response)
    } catch (error) {
      report(error)
      // The prompt replaced the waiting request; put it back.
      const again = refusals.current < REFUSALS_BEFORE_STOPPING
      if (mine === turn.current && handlers.current.active && again) void arm()
    } finally {
      setLoading(false)
    }
  }, [arm, finish, report])

  return { loading, signIn }
}
