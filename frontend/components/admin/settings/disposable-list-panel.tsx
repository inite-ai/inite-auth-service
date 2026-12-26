'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'
import type { AxiosRequestConfig } from 'axios'
import api from '@/lib/api'
import { Badge } from '@/components/ui'
import { failure } from '../failure'

interface SourceStatus {
  source: string
  domainCount: number
  fetchedAt: string | null
  checkedAt: string | null
  lastError: string | null
  lastErrorAt: string | null
}

interface ListStatus {
  enabled: boolean
  domainsInMemory: number
  waitingForFirstList: boolean
  refreshHours: number
  refusedSources: string[]
  sources: SourceStatus[]
  refreshed?: boolean
}

const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleString() : 'never')

function headline(status: ListStatus): string {
  if (!status.enabled) return 'Switched off: only your own blocked domains apply, and nothing is fetched.'
  if (status.waitingForFirstList) {
    return 'No list has been fetched yet. Until one arrives only your own blocked domains and the short built-in list apply.'
  }
  return `${status.domainsInMemory.toLocaleString()} domains in use. Each source is asked every ${status.refreshHours} h.`
}

/**
 * The fetched list of disposable-mail domains: what the server holds, from
 * where, when it last succeeded or failed, and "Refresh now". The list
 * itself is not edited here: the operator's own parts are the settings
 * below it (extra blocked domains, exceptions, sources).
 */
export default function DisposableListPanel({ config }: { config: AxiosRequestConfig }) {
  const [status, setStatus] = useState<ListStatus | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await api.get('/admin/signup/disposable-list', config)
      setStatus(res.data as ListStatus)
    } catch {
      setStatus(null)
    }
  }, [config])

  useEffect(() => { load() }, [load])

  const refresh = async () => {
    setBusy(true)
    try {
      const res = await api.post('/admin/signup/disposable-list/refresh', {}, config)
      const next = res.data as ListStatus
      setStatus(next)
      if (!next.refreshed) toast('A refresh is already running')
      else if (next.sources.some((s) => s.lastError)) toast.error('A source could not be refreshed; the list held is kept')
      else toast.success('Disposable-mail list refreshed')
    } catch (err) {
      toast.error(failure('Failed to refresh the list', err))
    } finally {
      setBusy(false)
    }
  }

  if (!status) return null

  return (
    <div className="px-4 py-3 border-b border-[var(--border)]" data-testid="disposable-list-status">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-[var(--text)]">Disposable-mail list</span>
            {!status.enabled && <Badge variant="neutral">off</Badge>}
            {status.enabled && status.waitingForFirstList && <Badge variant="warning">no list yet</Badge>}
          </div>
          <p className="mt-1 text-xs text-[var(--text-muted)] max-w-prose">{headline(status)}</p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={busy || !status.enabled}
          className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-md border border-[var(--border)] text-xs text-[var(--text)] hover:bg-[var(--bg-overlay)] disabled:opacity-50"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Refresh now
        </button>
      </div>

      <ul className="mt-3 space-y-2">
        {status.sources.map((s) => (
          <li key={s.source} className="text-xs text-[var(--text-muted)]">
            <div className="font-mono text-[var(--text)] break-all">{s.source}</div>
            <div className="mt-0.5">
              {s.domainCount.toLocaleString()} domains · list changed {when(s.fetchedAt)} · last successful
              refresh {when(s.checkedAt)}
            </div>
            {s.lastError && (
              <div className="mt-0.5 text-[color:var(--danger)]">
                Last error: {s.lastError} ({when(s.lastErrorAt)}). The list held is kept.
              </div>
            )}
          </li>
        ))}
        {status.refusedSources.map((s) => (
          <li key={s} className="text-xs text-[color:var(--danger)] break-all">
            Not fetched, not an https URL: <span className="font-mono">{s}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
