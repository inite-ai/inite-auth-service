'use client'

import { Suspense } from 'react'
import { AppHeader } from '@/components/AppHeader'
import SecondStep from '@/components/SecondStep'
import { AuthPageFallback, useOAuthParams } from '@/components/auth-page/shared'

function SecondStepContent() {
  const oauthParams = useOAuthParams()
  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader hideUserMenu />
      <main className="max-w-md mx-auto px-4 py-12 sm:py-16">
        <SecondStep oauthParams={oauthParams} />
      </main>
    </div>
  )
}

/** The second step of a sign-in: /login/second-step (lib/secondStep.ts). */
export default function SecondStepPage() {
  return (
    <Suspense fallback={<AuthPageFallback />}>
      <SecondStepContent />
    </Suspense>
  )
}
