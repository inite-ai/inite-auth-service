'use client'

import { useEffect, useState } from 'react'
import { Wallet } from 'lucide-react'
import toast from 'react-hot-toast'
import { useRouter } from 'next/navigation'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { OAuthParams, isOAuthFlow, buildConsentUrl } from '@/lib/oauthHelpers'
import { goToSecondStep, owesSecondStep } from '@/lib/secondStep'
import { Button, Card, CardHeader } from '@/components/ui'
import { discoverEvmWallets, type EvmWallet } from '@/lib/evm-wallets'
import { EvmWalletChooser } from '@/components/EvmWalletChooser'
import { useChallenge } from '@/components/Challenge'
import { attachStatus } from '@/lib/emailAttach'

interface WalletAuthProps {
  oauthParams: OAuthParams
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
  const [loading, setLoading] = useState(false)
  // null until the browser has been asked which wallets it has.
  const [wallets, setWallets] = useState<EvmWallet[] | null>(null)
  const [choosing, setChoosing] = useState(false)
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
    if (wallets.length === 1) void signIn(wallets[0])
    else setChoosing(true)
  }

  const signIn = async ({ provider }: EvmWallet) => {
    setChoosing(false)
    setLoading(true)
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
      toast.success('Signed in')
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
        router.push('/account')
      }
    } catch (error: any) {
      toast.error(
        challenge.errorMessage(error) ||
          error.response?.data?.message ||
          error?.message ||
          'Could not sign in with your wallet',
      )
    } finally {
      challenge.reset()
      setLoading(false)
    }
  }

  if (wallets !== null && wallets.length === 0) {
    return (
      <Card>
        <CardHeader
          icon={<Wallet className="w-8 h-8 text-white" />}
          iconClassName="from-amber-500 to-orange-600"
          title="No Ethereum wallet detected"
          description="Install a Web3 wallet (e.g. MetaMask) to sign in with Ethereum."
        />
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader
        icon={<Wallet className="w-8 h-8 text-white" />}
        iconClassName="from-amber-500 to-orange-600"
        title="Sign in with your wallet"
        description="Connect your Web3 wallet and sign a message — no password needed."
      />
      {challenge.widget}
      <Button
        type="button"
        loading={loading || wallets === null}
        disabled={challenge.pending}
        onClick={start}
        icon={<Wallet className="w-5 h-5" />}
      >
        {loading ? 'Waiting for wallet…' : 'Connect wallet & sign'}
      </Button>
      {choosing && wallets && (
        <div className="mt-3">
          <EvmWalletChooser wallets={wallets} label="Which wallet?" onChoose={signIn} />
        </div>
      )}
    </Card>
  )
}
