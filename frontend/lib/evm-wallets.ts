/**
 * The Ethereum wallets in this browser.
 *
 * With two extensions installed, `window.ethereum` is whichever one won the
 * race to set it, and the person is asked by a wallet they did not mean.
 * EIP-6963 has each extension announce itself in answer to one event, so the
 * person picks. A browser where nothing announces (an old extension, a
 * wallet's in-app browser) still has `window.ethereum`, offered as one choice.
 */
import api from '@/lib/api'

export interface Eip1193 {
  request(args: { method: string; params?: any[] }): Promise<any>
}

export interface EvmWallet {
  id: string
  name: string
  /** A data: image from the wallet, or empty. Never a link to fetch. */
  icon: string
  provider: Eip1193
}

interface WalletConfig {
  walletConnectProjectId: string
  tonLinkingEnabled: boolean
}

let config: Promise<WalletConfig> | undefined

/** What the admin has set for wallets, read from the API when first needed. */
function walletConfig(): Promise<WalletConfig> {
  config ??= api
    .get('/auth/wallet/config')
    .then((res) => ({
      walletConnectProjectId:
        typeof res.data?.walletConnectProjectId === 'string' ? res.data.walletConnectProjectId : '',
      tonLinkingEnabled: res.data?.tonLinkingEnabled === true,
    }))
    .catch(() => {
      config = undefined
      return { walletConnectProjectId: '', tonLinkingEnabled: false }
    })
  return config
}

/** The WalletConnect project id. Empty when there is none: WalletConnect is then not offered. */
export function walletConnectProjectId(): Promise<string> {
  return walletConfig().then((c) => c.walletConnectProjectId)
}

/** Whether linking a TON wallet is switched on (TON_WALLET_LINKING_ENABLED). Off when unknown. */
export function tonLinkingEnabled(): Promise<boolean> {
  return walletConfig().then((c) => c.tonLinkingEnabled)
}

export function discoverEvmWallets(waitMs = 300): Promise<EvmWallet[]> {
  if (typeof window === 'undefined') return Promise.resolve([])
  return new Promise((resolve) => {
    const found = new Map<string, EvmWallet>()
    const onAnnounce = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { info?: { uuid?: string; name?: string; icon?: string }; provider?: Eip1193 }
        | undefined
      const info = detail?.info
      if (!info?.uuid || !info.name || typeof detail?.provider?.request !== 'function') return
      const icon =
        typeof info.icon === 'string' && info.icon.startsWith('data:image/') ? info.icon : ''
      if (!found.has(info.uuid)) {
        found.set(info.uuid, { id: info.uuid, name: info.name, icon, provider: detail.provider })
      }
    }
    window.addEventListener('eip6963:announceProvider', onAnnounce)
    window.dispatchEvent(new Event('eip6963:requestProvider'))
    setTimeout(() => {
      window.removeEventListener('eip6963:announceProvider', onAnnounce)
      const wallets = [...found.values()]
      if (wallets.length === 0 && window.ethereum) {
        wallets.push({ id: 'injected', name: 'Browser wallet', icon: '', provider: window.ethereum })
      }
      resolve(wallets)
    }, waitMs)
  })
}
