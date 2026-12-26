'use client'

import { useEffect, useRef } from 'react'
import toast from 'react-hot-toast'
import { TonConnectUIProvider, useTonConnectUI } from '@tonconnect/ui-react'
import api from '@/lib/api'
import { useT } from '@/lib/i18n'

/**
 * Links a TON wallet with a real TON Connect `ton_proof`.
 *
 * This file is the only place the TON Connect SDK is imported, and it is
 * loaded on demand (next/dynamic in ./index.tsx) when a person presses
 * "Link TON" with TON_WALLET_LINKING_ENABLED on. Mounted on every page, the
 * SDK fetched its wallet list from a third party from the sign-in page too.
 *
 * A proof is only issued at connect time, which is why an existing connection
 * is dropped first: reconnecting is the only way to ask for one.
 */
interface Props {
  /** Each new value asks for one linking attempt. */
  request: number
  accessToken: string
  onLinked: () => void
  onSettled: () => void
}

function Run({ request, accessToken, onLinked, onSettled }: Props) {
  const t = useT()
  const [tonConnectUI] = useTonConnectUI()
  const handled = useRef(0)

  useEffect(() => {
    if (request === handled.current) return
    handled.current = request
    const auth = { headers: { Authorization: `Bearer ${accessToken}` } }
    void (async () => {
      try {
        // Server-issued, single-use: the wallet must sign a payload we minted,
        // so a proof captured anywhere else carries the wrong one.
        const { data } = await api.post('/auth/identity/wallet/ton/payload', {}, auth)

        // ton_proof only comes back with a fresh connect handshake.
        if (tonConnectUI.connected) await tonConnectUI.disconnect()
        tonConnectUI.setConnectRequestParameters({ state: 'ready', value: { tonProof: data.payload } })

        const wallet = await tonConnectUI.connectWallet()
        const item = wallet.connectItems?.tonProof
        if (!item || !('proof' in item)) {
          toast.error(t('account.wallets.proofRefused'))
          return
        }

        await api.post(
          '/auth/identity/wallet/ton/link',
          {
            address: wallet.account.address,
            publicKey: wallet.account.publicKey,
            walletStateInit: wallet.account.walletStateInit,
            proof: item.proof,
          },
          auth,
        )
        toast.success(t('account.wallets.linked'))
        onLinked()
      } catch (error: any) {
        // The UI rejects with a plain Error when the user closes the modal.
        if (/reject|cancel|abort/i.test(error?.message ?? '')) toast.error(t('account.wallets.cancelled'))
        else toast.error(error.response?.data?.message || t('error.network'))
      } finally {
        tonConnectUI.setConnectRequestParameters(null)
        onSettled()
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request])

  return null
}

export default function TonLink(props: Props) {
  return (
    <TonConnectUIProvider manifestUrl={`${window.location.origin}/tonconnect-manifest.json`}>
      <Run {...props} />
    </TonConnectUIProvider>
  )
}
