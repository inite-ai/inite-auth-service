'use client'

import { useState } from 'react'
import { MailCheck } from 'lucide-react'
import { Card, CardHeader } from '@/components/ui'
import { OAuthParams, buildLoginUrl } from '@/lib/oauthHelpers'
import { useT } from '@/lib/i18n'

/**
 * What a password sign-up answers with. The server says the same thing for
 * a new address and for one that already has an account, so this panel does
 * too: the mail tells the owner of the address which it was.
 */
export default function SignupSent({ email, oauthParams }: { email: string; oauthParams: OAuthParams }) {
  const t = useT()
  const [allowed, setAllowed] = useState(false)

  // For a person who once answered "this wasn't me": lets mail through again
  // and resends. The server answers the same whether anything was held back.
  const allowAgain = async () => {
    await fetch('/v1/auth/mail/allow', { method: 'POST', credentials: 'include' }).catch(() => undefined)
    setAllowed(true)
  }

  return (
    <Card>
      <CardHeader
        icon={<MailCheck className="w-8 h-8 text-white" />}
        iconClassName="from-gray-600 to-gray-800"
        title={t('mail.signup.sent.title')}
        description={t('mail.signup.sent.body', { email })}
      />
      <div className="space-y-3 text-center text-sm">
        <p className="text-gray-600 dark:text-gray-400">{t('mail.signup.sent.nothing')}</p>
        {allowed ? (
          <p className="text-gray-600 dark:text-gray-400">{t('mail.signup.sent.allowed')}</p>
        ) : (
          <>
            <button type="button" onClick={allowAgain} className="text-blue-600 dark:text-blue-400 hover:underline">
              {t('mail.signup.sent.allow')}
            </button>
            <p className="text-xs text-gray-500">{t('mail.signup.sent.allowHint')}</p>
          </>
        )}
        <a
          href={buildLoginUrl({ ...oauthParams, loginHint: email })}
          className="block text-blue-600 dark:text-blue-400 hover:underline"
        >
          {t('mail.signup.sent.signIn')}
        </a>
      </div>
    </Card>
  )
}
