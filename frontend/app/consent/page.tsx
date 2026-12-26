'use client'

import { useEffect, useState, Suspense } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import { Loader2, CheckCircle, XCircle, User, LogOut, ExternalLink, AppWindow } from 'lucide-react'
import { motion } from 'framer-motion'
import { authStorage } from '@/lib/authStorage'
import { extractOAuthParams, buildLoginUrl, buildAuthorizeUrl, parseAuthorizationDetails, requestConsent, decideConsent, ConsentAnswer, ConsentScreen, OAuthParams } from '@/lib/oauthHelpers'
import { navigateToClient, safeExternalHref } from '@/lib/safeUrl'
import { ConsentDestination } from '@/components/ConsentDestination'
import { Button, Card } from '@/components/ui'
import { AppHeader } from '@/components/AppHeader'
import { ConsentGrants } from '@/components/ConsentGrants'
import { ConsentScopes } from '@/components/ConsentScopes'
import { useT } from '@/lib/i18n'
import { attachStatus } from '@/lib/emailAttach'

interface UserInfo {
  id: string
  email: string
  name?: string
}

/** A fresh first-party token from the browser session, or null. */
async function sessionToken(): Promise<string | null> {
  try {
    const response = await fetch('/v1/auth/session/me', { credentials: 'include' })
    const data = await response.json()
    if (!data.authenticated || !data.access_token) return null
    authStorage.save({ accessToken: data.access_token, userId: data.user?.id })
    return data.access_token
  } catch {
    return null
  }
}

function ConsentContent() {
  const t = useT()
  const searchParams = useSearchParams()
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [user, setUser] = useState<UserInfo | null>(null)
  // What the server said to show. Until it answers there is no screen and no button.
  const [screen, setScreen] = useState<ConsentScreen | null>(null)
  const [oauthParams, setOauthParams] = useState<OAuthParams | null>(null)

  useEffect(() => {
    const params = extractOAuthParams(searchParams)
    setOauthParams(params)

    const init = async () => {
      // Load user
      const token = authStorage.getValidToken() ?? (await sessionToken())
      const userId = authStorage.getUserId()

      if (!userId || !token) {
        router.push(buildLoginUrl(params))
        return
      }

      // The server validates the request and decides whether to ask. Nothing
      // to ask (own app, scopes already approved): straight back.
      try {
        const answer = await requestConsent(token, params)
        if (!follow(answer, params)) return
        if (answer.kind === 'ask') setScreen(answer.screen)
      } catch (err: any) {
        // An account created without an e-mail address adds one first
        // (app/attach-email), then comes back to this request.
        if ((await attachStatus(token))?.required) {
          window.location.replace(`/attach-email${window.location.search}`)
          return
        }
        setError(err.message || t('consent.error.generic'))
      }

      try {
        const payload = JSON.parse(atob(token.split('.')[1]))
        setUser({ id: userId, email: payload.email || 'Unknown', name: payload.name })
      } catch {
        setUser({ id: userId, email: 'Unknown' })
      }
    }

    init()
  }, [searchParams, router])

  /**
   * Act on an answer that leaves the page. Returns true when the page stays.
   * The redirect is the server's, built from a registered redirect URI, and
   * still only followed when it is https (or a loopback).
   */
  const follow = (answer: ConsentAnswer, params: OAuthParams): boolean => {
    if (answer.kind === 'redirect') navigateToClient(answer.redirectTo)
    else if (answer.kind === 'login') {
      // The stored token is not this browser session's: drop it, so the next
      // one comes from the session and the two cannot disagree again.
      authStorage.clear()
      router.push(buildLoginUrl(params))
    }
    // A stronger sign-in is needed first (a wallet grant asks for a passkey):
    // /authorize runs the step-up and comes back here.
    else if (answer.kind === 'step-up') window.location.href = buildAuthorizeUrl(params)
    else return true
    return false
  }

  // RFC 9396 fine-grained grants, as the server normalised them.
  const rarDetails = parseAuthorizationDetails(screen?.authorizationDetails)
  const rarMalformed = !!screen?.authorizationDetails && !rarDetails

  const decide = async (decision: 'approve' | 'deny') => {
    if (!oauthParams || !screen) return
    setLoading(true)
    try {
      const token = authStorage.getValidToken() ?? (await sessionToken())
      if (!token) {
        router.push(buildLoginUrl(oauthParams))
        return
      }
      follow(await decideConsent(token, screen.ticket, decision), oauthParams)
    } catch (err: any) {
      setError(err.message || t('consent.error.generic'))
    } finally {
      setLoading(false)
    }
  }

  const handleSwitchAccount = () => {
    if (!oauthParams) return
    authStorage.clear()
    const loginPath = buildLoginUrl(oauthParams)
    const fullLoginUrl = new URL(loginPath, window.location.origin).toString()
    window.location.href = `/oauth/logout?post_logout_redirect_uri=${encodeURIComponent(fullLoginUrl)}`
  }

  // Error state
  if (error) {
    // Nothing was granted. The ways on: ask again, or as somebody else.
    return (
      <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center p-4">
        <Card className="max-w-md w-full text-center">
          <XCircle className="w-16 h-16 text-red-500 mx-auto mb-4" aria-hidden="true" />
          <h1 className="text-xl font-bold text-red-600 mb-2">{t('consent.error.title')}</h1>
          <p role="alert" className="text-gray-600 dark:text-gray-400">{error}</p>
          <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">{t('consent.error.nothingGranted')}</p>
          <div className="mt-6 flex flex-col gap-3">
            <Button onClick={() => window.location.reload()}>{t('consent.error.retry')}</Button>
            <Button variant="secondary" onClick={handleSwitchAccount}>
              {t('consent.switchAccount')}
            </Button>
          </div>
        </Card>
      </div>
    )
  }

  if (!user || !oauthParams || !screen) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <Loader2 className="w-12 h-12 text-blue-500 animate-spin" />
      </div>
    )
  }

  const clientInfo = screen.client
  const logoUrl = safeExternalHref(clientInfo.logoUrl)
  const privacyUrl = safeExternalHref(clientInfo.privacyPolicyUrl)
  const termsUrl = safeExternalHref(clientInfo.termsOfServiceUrl)

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader hideUserMenu context={t('consent.header')} />
      <motion.div
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }}
        className="max-w-md mx-auto px-4 py-12"
      >
        <Card className="w-full">
          {/* Header */}
          <div className="text-center mb-8">
            <div className="w-20 h-20 bg-gradient-to-br from-blue-500 to-purple-600 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg overflow-hidden">
              {logoUrl ? (
                <img src={logoUrl} alt="" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
              ) : (
                <AppWindow className="w-10 h-10 text-white" />
              )}
            </div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
              {t('consent.title')}
            </h1>
            <p className="text-gray-600 dark:text-gray-400">
              <span className="font-semibold text-blue-600">{clientInfo.name}</span>
              {' '}{t('consent.wantsAccess')}
            </p>
            <ConsentDestination verified={clientInfo.verified} clientHost={clientInfo.host} redirectHost={screen.redirectHost} loopbackOnly={screen.loopbackOnly} resource={screen.resource} />
          </div>

          {/* User info */}
          <div className="bg-gray-50 dark:bg-gray-700 rounded-xl p-4 mb-6">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 bg-gradient-to-br from-gray-600 to-gray-800 rounded-full flex items-center justify-center shrink-0">
                <User className="w-6 h-6 text-white" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-gray-900 dark:text-white truncate">
                  {user.name || t('consent.user')}
                </p>
                <p className="text-sm text-gray-500 dark:text-gray-400 truncate">
                  {user.email}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleSwitchAccount}
              disabled={loading}
              className="mt-3 w-full flex items-center justify-center gap-2 py-2 text-sm font-medium text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 hover:bg-gray-100 dark:hover:bg-gray-600 rounded-lg transition-colors disabled:opacity-50 disabled:pointer-events-none"
            >
              <LogOut className="w-4 h-4 shrink-0" />
              {t('consent.switchAccount')}
            </button>
          </div>

          {/* Permissions */}
          <div className="mb-8">
            <ConsentScopes scope={screen.scope} newScope={screen.newScope} approvedScope={screen.approvedScope} />
          </div>

          {/* Fine-grained agent grants (RFC 9396) */}
          <ConsentGrants details={rarDetails} malformed={rarMalformed} />

          {/* Actions */}
          <div className="flex gap-3">
            <Button
              variant="secondary"
              onClick={() => decide('deny')}
              disabled={loading}
              className="flex-1"
            >
              {t('common.cancel')}
            </Button>
            <Button
              onClick={() => decide('approve')}
              loading={loading}
              icon={!loading && <CheckCircle className="w-5 h-5" />}
              className="flex-1 from-blue-500 to-purple-600 hover:from-blue-600 hover:to-purple-700"
            >
              {loading ? t('consent.allowing') : t('consent.allow')}
            </Button>
          </div>

          {/* Privacy / Terms links */}
          {(privacyUrl || termsUrl) && (
            <div className="flex items-center justify-center gap-4 mt-4 text-xs text-gray-500 dark:text-gray-400">
              {privacyUrl && (
                <a
                  href={privacyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1 hover:text-blue-400 transition"
                >
                  {t('consent.privacy')} <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {termsUrl && (
                <a
                  href={termsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1 hover:text-blue-400 transition"
                >
                  {t('consent.terms')} <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}

          {/* Footer */}
          <p className="text-xs text-gray-500 dark:text-gray-400 text-center mt-4">
            {t('consent.footer')}
          </p>
        </Card>
      </motion.div>
    </div>
  )
}

export default function ConsentPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-[var(--bg)]">
        <Loader2 className="w-12 h-12 text-blue-500 animate-spin" />
      </div>
    }>
      <ConsentContent />
    </Suspense>
  )
}
