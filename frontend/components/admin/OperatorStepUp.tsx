'use client'

import { useState } from 'react'
import { Fingerprint } from 'lucide-react'
import { startAuthentication } from '@simplewebauthn/browser'
import toast from 'react-hot-toast'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { Button } from '@/components/ui'

/**
 * Shown in place of the admin panel when the server answers
 * `passkey_step_up_required`: the account is a platform operator, but this
 * session has no recent passkey sign-in (OPERATOR_REQUIRES_PASSKEY). One
 * passkey ceremony with a passkey of the same account raises the session and
 * returns a token the admin API accepts.
 */
export default function OperatorStepUp({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false)

  const stepUp = async () => {
    setBusy(true)
    try {
      const token = authStorage.getValidToken()
      const config = token ? { headers: { Authorization: `Bearer ${token}` } } : undefined
      const { data: options } = await api.post('/auth/passkey/step-up/options', {}, config)
      const response = await startAuthentication({ optionsJSON: options })
      const { data } = await api.post('/auth/passkey/step-up/verify', { response }, config)
      authStorage.save({ accessToken: data.access_token })
      onDone()
    } catch (error: any) {
      toast.error(
        error.response?.data?.message ||
          'Passkey confirmation failed. Use a passkey registered on this account.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="max-w-md mx-auto px-4 py-24 text-center">
      <Fingerprint className="w-8 h-8 mx-auto text-[var(--text-muted)]" />
      <h1 className="mt-4 text-lg font-semibold text-[var(--text)]">Confirm with your passkey</h1>
      <p className="mt-2 text-sm text-[var(--text-muted)]">
        Operator access needs a recent passkey sign-in. Confirm with a passkey of this account to
        open the admin panel. If you have none yet, add one on your account page first.
      </p>
      <div className="mt-6 flex justify-center gap-2">
        <Button onClick={stepUp} disabled={busy}>
          {busy ? 'Waiting for passkey…' : 'Use passkey'}
        </Button>
        <a
          href="/account"
          className="h-9 px-3 inline-flex items-center text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
        >
          Account
        </a>
      </div>
    </div>
  )
}
