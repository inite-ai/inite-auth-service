'use client'

import { I18nProvider } from '@/lib/i18n'
import { ReauthPrompt } from '@/components/ReauthPrompt'

/**
 * What every page needs. The TON Connect SDK is not here: it fetches its
 * wallet list from a third party as soon as it mounts, so it is loaded only
 * when a person opens the TON option (components/account/wallets/TonLink.tsx).
 */
export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      {children}
      <ReauthPrompt />
    </I18nProvider>
  )
}
