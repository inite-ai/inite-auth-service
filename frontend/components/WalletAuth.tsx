'use client'

import { useEffect, useState } from 'react'
import { Wallet } from 'lucide-react'
import toast from 'react-hot-toast'
import { useRouter } from 'next/navigation'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { afterSignInPath } from '@/lib/return-to'
import { OAuthParams, isOAuthFlow, buildConsentUrl } from '@/lib/oauthHelpers'
import { goToSecondStep, owesSecondStep } from '@/lib/secondStep'
import { Button, Card, CardHeader, FormError } from '@/components/ui'
import { discoverEvmWallets, type EvmWallet } from '@/lib/evm-wallets'
import { EvmWalletChooser } from '@/components/EvmWalletChooser'
import { useChallenge } from '@/components/Challenge'
import { attachStatus } from '@/lib/emailAttach'
import { useT } from '@/lib/i18n'

interface WalletAuthProps {
  oauthParams: OAuthParams
}

/** EIP-1193: the person said no in the wallet (4001), or closed its window. */
function declined(error: any): boolean {
  const code = error?.code ?? error?.cause?.code
  return code === 4001 || code === 'ACTION_REJECTED' || /user (rejected|denied)|rejected the request/i.test(error?.message ?? '')
}

/**
 * Sign-In With Ethereum (EIP-4361) login. One tap: connect the wallet (the
 * person picks when the browser has several), fetch a server-issued
 * challenge, personal_sign it, then verify. On success the server
 * establishes the first-party session and returns an access token (same shape
 * as the other methods), so we save it and continue the OAuth flow / account.
 */
export default function WalletAuth({ oauthParams }: WalletAuthProps) {
  const router = useRouter()
  const t = useT()
  const [loading, setLoading] = useState(false)
  // null until the browser has been asked which wallets it has.
  const [wallets, setWallets] = useState<EvmWallet[] | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Shown whenever the challenge is on for sign-ups. The server asks for the
  // token only when this sign-in creates an account, which nobody knows
  // before the wallet has signed: so the page always sends one.
  const challenge = useChallenge('signup', 'wallet_signup')

  useEffect(() => {
    let live = true
    void discoverEvmWallets().then((found) => live && setWallets(found))
    return () => {
      live = false
    }
  }, [])

  const start = () => {
    if (!wallets?.length) return
    setError(null)
    if (wallets.length === 1) void signIn(wallets[0])
    else setChoosing(true)
  }

  const signIn = async ({ provider }: EvmWallet) => {
    setChoosing(false)
    setLoading(true)
    setError(null)
    try {
      const accounts: string[] = await provider.request({
        method: 'eth_requestAccounts',
      })
      const addr = accounts[0]
      const {
        data: { message },
      } = await api.post('/auth/wallet/siwe/challenge', { address: addr })
      const signature: string = await provider.request({
        method: 'personal_sign',
        params: [message, addr],
      })
      const { data } = await api.post(
        '/auth/wallet/siwe/verify',
        { message, signature },
        { headers: challenge.headers() },
      )
      if (owesSecondStep(data)) return goToSecondStep()
      toast.success(t('auth.otp.success'))
      authStorage.save({
        accessToken: data.access_token,
        userId: data.user?.id,
      })
      // An account created without an e-mail address adds one first.
      if ((await attachStatus(data.access_token))?.required) {
        window.location.href = `/attach-email${isOAuthFlow(oauthParams) ? window.location.search : ''}`
      } else if (isOAuthFlow(oauthParams)) {
        window.location.href = buildConsentUrl(oauthParams)
      } else {
        router.push(afterSignInPath())
      }
    } catch (error: any) {
      // Three sources: the server (its sentence, lib/api.ts), the person
      // saying no in the wallet, and the wallet itself, whose own text is in
      // whatever language it speaks and is not shown.
      setError(
        challenge.errorMessage(error) ||
          error.response?.data?.message ||
          t(error.response ? 'auth.wallet.failed' : declined(error) ? 'auth.wallet.rejected' : 'auth.wallet.failed'),
      )
    } finally {
      challenge.reset()
      setLoading(false)
    }
  }

  const icon = <Wallet className="w-4 h-4" aria-hidden="true" />

  if (wallets !== null && wallets.length === 0) {
    return (
      <Card>
        <CardHeader icon={icon} title={t('auth.wallet.none.title')} description={t('auth.wallet.none.body')} />
        <p className="text-sm text-[var(--text-muted)]">{t('auth.wallet.none.other')}</p>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader icon={icon} title={t('auth.wallet.title')} description={t('auth.wallet.subtitle')} />
      <div className="space-y-4">
        {challenge.widget}
        <FormError message={error} />
        <Button
          type="button"
          loading={loading || wallets === null}
          disabled={challenge.pending}
          onClick={start}
          icon={icon}
        >
          {loading ? t('auth.wallet.waiting') : t('auth.wallet.cta')}
        </Button>
        {choosing && wallets && (
          <EvmWalletChooser wallets={wallets} label={t('auth.wallet.which')} onChoose={signIn} />
        )}
      </div>
    </Card>
  )
}
