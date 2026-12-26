'use client'

import { useEffect, useState, useCallback, Suspense } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import { motion } from 'framer-motion'
import { CheckCircle, Loader2, XCircle } from 'lucide-react'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { afterSignInPath } from '@/lib/return-to'
import { OAuthParams, buildAuthorizeUrl } from '@/lib/oauthHelpers'
import { goToSecondStep, owesSecondStep } from '@/lib/secondStep'
import { Card, Button } from '@/components/ui'
import { useT } from '@/lib/i18n'

type VerifyStatus = 'confirm' | 'loading' | 'success' | 'error'

function VerifyContent() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const [status, setStatus] = useState<VerifyStatus>('confirm')
  const [message, setMessage] = useState('')
  const t = useT()

  const verifyMagicLink = useCallback(async (token: string) => {
    try {
      const { data } = await api.post('/auth/email/verify', { token })
      // Two-step sign-in: the link was the first step. The server keeps the
      // /authorize request the link carried and hands it back after the code.
      if (owesSecondStep(data)) return goToSecondStep()
      
      authStorage.save({
        accessToken: data.access_token,
        userId: data.user?.id,
      })
      
      const params: OAuthParams | null = data.oauth_params
      if (params?.clientId && params?.redirectUri && params?.state && params?.codeChallenge) {
        // OAuth flow: сессия уже поднята (verify), сразу редирект на authorize → callback приложения с code → сессия в приложении
        // Пересборка идёт через общий buildAuthorizeUrl: раньше здесь был
        // свой список из семи параметров, и resource (RFC 8707) в него не
        // входил — токен уезжал с aud: <client_id> вместо запрошенного ресурса.
        window.location.href = buildAuthorizeUrl(params)
        return
      }
      setMessage(t(data.is_new_user ? 'auth.magic.land.created' : 'auth.magic.land.signedIn'))
      setStatus('success')
      setTimeout(() => router.push(afterSignInPath()), 2000)
    } catch (error: any) {
      setStatus('error')
      // The refusal's sentence (lib/api.ts): the link is wrong, old or used.
      setMessage(error.response?.data?.message || t('error.network'))
    }
  }, [router, t])

  useEffect(() => {
    const token = searchParams.get('token')
    if (!token) {
      setStatus('error')
      setMessage(t('auth.magic.land.missing'))
      return
    }
  }, [searchParams, t])

  // Opening the link signs nobody in: the person confirms with one click.
  const confirm = () => {
    const token = searchParams.get('token')
    if (!token) return
    setStatus('loading')
    verifyMagicLink(token)
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100 dark:from-gray-900 dark:to-gray-800 flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
      >
        <Card className="p-12 text-center max-w-md">
          {status === 'confirm' && (
            <>
              <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
                {t('auth.welcome.title')}
              </h2>
              <p className="text-gray-600 dark:text-gray-400 mb-6">
                {t('auth.magic.land.body')}
              </p>
              <button
                type="button"
                onClick={confirm}
                className="w-full rounded-lg bg-blue-600 px-4 py-3 font-medium text-white hover:bg-blue-700"
              >
                {t('common.signIn')}
              </button>
            </>
          )}

          {status === 'loading' && (
            <>
              <Loader2 className="w-16 h-16 text-blue-500 animate-spin mx-auto mb-4" />
              <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
                {t('auth.magic.land.verifying')}
              </h2>
              <p className="text-gray-600 dark:text-gray-400">
                {t('auth.magic.land.verifyingBody')}
              </p>
            </>
          )}

          {status === 'success' && (
            <>
              <motion.div
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ type: 'spring', duration: 0.5 }}
              >
                <CheckCircle className="w-16 h-16 text-green-500 mx-auto mb-4" />
              </motion.div>
              <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
                {message}
              </h2>
              <p className="text-gray-600 dark:text-gray-400">
                {t('auth.magic.land.redirecting')}
              </p>
              <p className="text-sm text-gray-500 dark:text-gray-500 mt-2">
                {t('auth.magic.land.passkeyHint')}
              </p>
            </>
          )}

          {status === 'error' && (
            <>
              <XCircle className="w-16 h-16 text-red-500 mx-auto mb-4" />
              <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
                {t('auth.magic.land.failed')}
              </h2>
              <p role="alert" className="text-gray-600 dark:text-gray-400 mb-2">{message}</p>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">{t('auth.magic.land.failedNext')}</p>
              <Button onClick={() => router.push('/login')}>
                {t('auth.magic.land.newLink')}
              </Button>
            </>
          )}
        </Card>
      </motion.div>
    </div>
  )
}

export default function VerifyPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100 dark:from-gray-900 dark:to-gray-800 flex items-center justify-center p-4">
        <Card className="p-12 text-center max-w-md">
          <Loader2 className="w-16 h-16 text-blue-500 animate-spin mx-auto mb-4" />
          <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
            …
          </h2>
        </Card>
      </div>
    }>
      <VerifyContent />
    </Suspense>
  )
}
