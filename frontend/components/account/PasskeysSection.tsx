'use client'

import { useState } from 'react'
import { Fingerprint, Plus, Trash2, Smartphone, Laptop } from 'lucide-react'
import { startRegistration } from '@simplewebauthn/browser'
import toast from 'react-hot-toast'
import api from '@/lib/api'
import { passkeyFailureMessage } from '@/lib/passkey-messages'
import { useT } from '@/lib/i18n'
import { Button, Card, CardHeader, ConfirmDialog } from '@/components/ui'
import { Row, EmptyState, formatRelativeDays } from './shared'
import type { Passkey } from './types'

interface PasskeysSectionProps {
  passkeys: Passkey[]
  hasPassword: boolean
  accessToken: string
  onUpdate: () => void
}

export default function PasskeysSection({
  passkeys,
  hasPassword,
  accessToken,
  onUpdate,
}: PasskeysSectionProps) {
  const t = useT()
  const [adding, setAdding] = useState(false)
  const [pendingRemoval, setPendingRemoval] = useState<Passkey | null>(null)
  const [removing, setRemoving] = useState(false)

  const auth = { headers: { Authorization: `Bearer ${accessToken}` } }

  const handleAdd = async () => {
    setAdding(true)
    try {
      const { data: options } = await api.post(
        '/auth/passkey/registration/options',
        {},
        auth,
      )
      const response = await startRegistration({ optionsJSON: options })
      // The server reads the expected challenge from Redis (where /options
      // stored it) — the client is never trusted to supply it.
      await api.post('/auth/passkey/registration/verify', { response }, auth)
      toast.success(t('account.passkeys.added'))
      onUpdate()
    } catch (error: any) {
      if (error.name === 'NotAllowedError') {
        toast.error(t('account.passkeys.cancelled'))
      } else if (error.name === 'InvalidStateError') {
        toast.error(t('account.passkeys.exists'))
      } else {
        const message = passkeyFailureMessage(error, 'create')
        if (message) toast.error(message)
      }
    } finally {
      setAdding(false)
    }
  }

  const handleRemove = async () => {
    if (!pendingRemoval) return
    setRemoving(true)
    try {
      await api.post('/auth/passkey/delete', { passkeyId: pendingRemoval.id }, auth)
      toast.success(t('account.passkeys.removed'))
      setPendingRemoval(null)
      onUpdate()
    } catch (error: any) {
      toast.error(
        error.response ? passkeyFailureMessage(error, 'confirm') || t('error.network') : t('error.network'),
      )
    } finally {
      setRemoving(false)
    }
  }

  const addButton = (
    <Button
      size="sm"
      block={false}
      loading={adding}
      onClick={handleAdd}
      icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
    >
      {t('account.passkeys.add')}
    </Button>
  )

  // Removing the last passkey changes how the person signs in next time —
  // worth naming before the confirmation rather than after.
  const isLastPasskey = passkeys.length === 1

  return (
    <>
      <Card>
        <CardHeader
          icon={<Fingerprint className="h-4 w-4" aria-hidden="true" />}
          title={t('account.passkeys.title')}
          description={t('account.passkeys.subtitle')}
          action={passkeys.length > 0 ? addButton : undefined}
        />

        {passkeys.length === 0 ? (
          <EmptyState
            icon={<Fingerprint className="h-4 w-4" aria-hidden="true" />}
            title={t('account.passkeys.empty')}
            hint={t('account.passkeys.empty.hint')}
            action={addButton}
          />
        ) : (
          <div className="space-y-2">
            {passkeys.map((passkey) => (
              <Row
                key={passkey.id}
                icon={
                  /phone|mobile|android|ios/i.test(passkey.name ?? '') ? (
                    <Smartphone className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Laptop className="h-4 w-4" aria-hidden="true" />
                  )
                }
                title={
                  <>
                    {passkey.name || t('account.passkeys.unnamed')}
                    {passkey.synced != null && (
                      <span className="ml-2 text-xs font-normal text-[var(--text-faint)]">
                        {t(passkey.synced ? 'account.passkeys.synced' : 'account.passkeys.oneDevice')}
                      </span>
                    )}
                  </>
                }
                description={
                  <span className="flex flex-wrap gap-x-2">
                    <span>
                      {t('account.passkeys.addedOn')} {formatRelativeDays(passkey.createdAt)}
                    </span>
                    <span className="text-[var(--text-faint)]">
                      ·{' '}
                      {passkey.lastUsedAt
                        ? `${t('account.passkeys.lastUsed')} ${formatRelativeDays(passkey.lastUsedAt)}`
                        : t('account.passkeys.neverUsed')}
                    </span>
                  </span>
                }
                action={
                  <Button
                    variant="ghost"
                    size="sm"
                    block={false}
                    aria-label={t('account.passkeys.remove')}
                    onClick={() => setPendingRemoval(passkey)}
                    icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                  />
                }
              />
            ))}
          </div>
        )}

      </Card>

      <ConfirmDialog
        open={!!pendingRemoval}
        intent="danger"
        title={t('account.passkeys.remove')}
        description={
          <>
            {t('account.passkeys.remove.confirm')}
            {isLastPasskey && (
              <span className="mt-1.5 block text-[color:var(--warning)]">
                {t(hasPassword ? 'account.passkeys.lastOne' : 'account.passkeys.lastOne.noPassword')}
              </span>
            )}
          </>
        }
        confirmLabel={t('account.passkeys.remove')}
        cancelLabel={t('common.cancel')}
        busy={removing}
        onConfirm={handleRemove}
        onCancel={() => setPendingRemoval(null)}
      />
    </>
  )
}
