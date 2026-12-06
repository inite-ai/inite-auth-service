'use client'

import { Wallet } from 'lucide-react'
import type { EvmWallet } from '@/lib/evm-wallets'

/** The wallets found in the browser, when there is more than one to pick from. */
export function EvmWalletChooser({
  wallets,
  label,
  onChoose,
}: {
  wallets: EvmWallet[]
  label: string
  onChoose: (wallet: EvmWallet) => void
}) {
  return (
    <div className="space-y-2" role="group" aria-label={label}>
      <p className="text-xs text-[var(--text-faint)]">{label}</p>
      {wallets.map((wallet) => (
        <button
          key={wallet.id}
          type="button"
          onClick={() => onChoose(wallet)}
          className="flex w-full items-center gap-3 rounded-lg border border-[var(--border)] px-3 py-2 text-left text-sm transition-colors hover:border-[var(--text-faint)]"
        >
          {wallet.icon ? (
            // eslint-disable-next-line @next/next/no-img-element -- the wallet's own data: icon
            <img src={wallet.icon} alt="" width={20} height={20} className="rounded" />
          ) : (
            <Wallet className="h-4 w-4" aria-hidden="true" />
          )}
          {wallet.name}
        </button>
      ))}
    </div>
  )
}
