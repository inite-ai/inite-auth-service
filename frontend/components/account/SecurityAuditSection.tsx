'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  ShieldAlert,
  KeyRound,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Globe,
  ChevronDown,
} from 'lucide-react'
import api from '@/lib/api'
import { useT } from '@/lib/i18n'
import { currentLocale } from '@/lib/i18n/current'
import type { TKey } from '@/lib/i18n/dictionary'
import { Button, Card, CardHeader, Badge, Skeleton } from '@/components/ui'
import { EmptyState, SectionError, describeUserAgent, asList } from './shared'
import { groupAuditEvents, type AuditEvent } from './audit-events'

/** Rows shown before the list has to be asked for in full. */
const COLLAPSED_ROWS = 5

type Tone = 'good' | 'warn' | 'info'
type EventMeta = { label: TKey; icon: typeof Activity; tone: Tone }

const meta = (label: TKey, icon: typeof Activity, tone: Tone): EventMeta => ({ label, icon, tone })

/** What the audit log calls an event, and what the person is told. */
const EVENT_META: Record<string, EventMeta> = {
  'auth.login.password': meta('account.activity.event.signedInPassword', KeyRound, 'good'),
  'auth.login.failed': meta('account.activity.event.signInFailed', ShieldAlert, 'warn'),
  'auth.flood.ip_blocked': meta('account.activity.event.ipBlocked', ShieldAlert, 'warn'),
  'identity.password.changed': meta('account.activity.event.passwordChanged', KeyRound, 'good'),
  'token.issued': meta('account.activity.event.appSignedIn', CheckCircle2, 'info'),
  'token.refreshed': meta('account.activity.event.sessionRenewed', RefreshCw, 'info'),
  'token.failed': meta('account.activity.event.appRefused', XCircle, 'warn'),
  'token.refused': meta('account.activity.event.appRefused', XCircle, 'warn'),
  'token.revoked': meta('account.activity.event.accessRevoked', XCircle, 'info'),
  'token.refresh.reuse_detected': meta('account.activity.event.reuseDetected', ShieldAlert, 'warn'),
  'token.failed.refresh_reuse': meta('account.activity.event.reuseDetected', ShieldAlert, 'warn'),
  'consent.granted': meta('account.activity.event.consentGranted', CheckCircle2, 'good'),
  'consent.revoked': meta('account.activity.event.consentRevoked', XCircle, 'info'),
  'consent.refused': meta('account.activity.event.consentRefused', XCircle, 'info'),
  'session.revoked': meta('account.activity.event.sessionRevoked', XCircle, 'info'),
  'passkey.added': meta('account.activity.event.passkeyAdded', KeyRound, 'good'),
  'passkey.removed': meta('account.activity.event.passkeyRemoved', KeyRound, 'info'),
  'passkey.refused': meta('account.activity.event.passkeyRefused', ShieldAlert, 'warn'),
  'device.approved': meta('account.activity.event.deviceApproved', CheckCircle2, 'good'),
  'device.refused': meta('account.activity.event.deviceRefused', XCircle, 'warn'),
  'account.created': meta('account.activity.event.accountCreated', CheckCircle2, 'good'),
}

/** The event itself, else its family (`token.issued.device_code` is a `token.issued`). */
function describeEvent(eventName: string): EventMeta {
  for (let name = eventName; name; name = name.slice(0, Math.max(name.lastIndexOf('.'), 0))) {
    if (EVENT_META[name]) return EVENT_META[name]
  }
  return meta('account.activity.event.other', Activity, 'info')
}

const TONE_CLASS = {
  good: 'text-[color:var(--success)]',
  warn: 'text-[color:var(--warning)]',
  info: 'text-[var(--text-faint)]',
} as const

/**
 * Recent security events.
 *
 * This section used to render all twenty rows unconditionally, which on a
 * typical account meant ~1900px of identical "Signed in with password" —
 * roughly two full screens sitting between Security and everything below it.
 * It now collapses to five, folds consecutive identical events into a single
 * row with a count, and only expands on request.
 */
export default function SecurityAuditSection({ accessToken }: { accessToken: string }) {
  const t = useT()
  const [events, setEvents] = useState<AuditEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const { data } = await api.get('/auth/security/audit?limit=20', {
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      setEvents(asList<AuditEvent>(data?.rows))
    } catch (err: any) {
      setError(err?.response?.data?.message ?? t('error.network'))
    } finally {
      setLoading(false)
    }
  }, [accessToken, t])

  useEffect(() => {
    load()
  }, [load])

  const groups = useMemo(() => groupAuditEvents(events), [events])
  const visible = expanded ? groups : groups.slice(0, COLLAPSED_ROWS)
  const hidden = groups.length - visible.length

  return (
    <Card>
      <CardHeader
        icon={<Activity className="h-4 w-4" aria-hidden="true" />}
        title={t('account.activity.title')}
        description={t('account.activity.subtitle')}
      />

      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} height="h-10" />
          ))}
        </div>
      ) : error ? (
        <SectionError
          title={t('account.error.title')}
          message={error}
          retryLabel={t('account.error.retry')}
          onRetry={load}
        />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={<Activity className="h-4 w-4" aria-hidden="true" />}
          title={t('account.activity.empty')}
          hint={t('account.activity.empty.hint')}
        />
      ) : (
        <>
          <ul className="divide-y divide-[var(--border)]">
            {visible.map((group) => {
              const shown = describeEvent(group.event)
              const Icon = shown.icon
              const device = describeUserAgent(group.latest.userAgent)

              return (
                <li key={group.id} className="flex items-start gap-3 py-2.5">
                  <Icon
                    className={`mt-0.5 h-4 w-4 shrink-0 ${TONE_CLASS[shown.tone]}`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-sm text-[var(--text)]">
                          {t(shown.label, { event: group.event })}
                        </span>
                        {group.count > 1 && (
                          <Badge variant="neutral">
                            {t('account.activity.repeated', { count: group.count })}
                          </Badge>
                        )}
                      </span>
                      <time
                        dateTime={group.latest.ts}
                        className="shrink-0 text-xs text-[var(--text-faint)]"
                      >
                        {new Date(group.latest.ts).toLocaleString(currentLocale())}
                      </time>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--text-faint)]">
                      <span>{device ?? t('account.activity.unknownDevice')}</span>
                      {group.latest.ip && (
                        <span className="inline-flex items-center gap-1">
                          <Globe className="h-3 w-3" aria-hidden="true" />
                          {group.latest.ip}
                        </span>
                      )}
                      {group.latest.errorMessage && (
                        <span className="text-[color:var(--warning)]">
                          {group.latest.errorMessage}
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>

          {(hidden > 0 || expanded) && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-2"
              onClick={() => setExpanded((v) => !v)}
              iconTrailing={
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              }
            >
              {expanded
                ? t('account.activity.showLess')
                : t('account.activity.showAll', { count: groups.length })}
            </Button>
          )}
        </>
      )}
    </Card>
  )
}
