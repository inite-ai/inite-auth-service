'use client'

import { ScopeList } from '@/components/ScopeList'
import { useT } from '@/lib/i18n'

/**
 * The permissions of a consent request. When the person has approved this
 * application before and it now asks for more, only the new permissions are
 * put as the question; the ones already allowed are listed below, apart.
 */
export function ConsentScopes({
  scope,
  newScope,
  approvedScope,
}: {
  scope: string
  newScope: string
  approvedScope: string
}) {
  const t = useT()
  const incremental = newScope.trim() !== '' && approvedScope.trim() !== ''
  const heading = 'text-sm font-medium text-gray-700 dark:text-gray-300 mb-3'
  if (!incremental) {
    return (
      <>
        <h3 className={heading}>{t('consent.permissions')}</h3>
        <ScopeList scope={scope} />
      </>
    )
  }
  return (
    <>
      <h3 className={heading}>{t('consent.permissionsMore')}</h3>
      <ScopeList scope={newScope} />
      <h3 className="text-xs font-medium text-gray-500 dark:text-gray-400 mt-5 mb-2">
        {t('consent.alreadyAllowed')}
      </h3>
      <div className="opacity-60">
        <ScopeList scope={approvedScope} />
      </div>
    </>
  )
}
