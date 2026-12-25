'use client'

import { BellRing, UserX } from 'lucide-react'
import { Badge } from '@/components/ui'
import { formatRelative } from '../form-controls'
import { Mono } from './burst-table'
import { ALERT_RULE_LABELS, AlertRow, SUSPENSION_LABELS, short } from './types'

function subjectOf(alert: AlertRow) {
  if (alert.subjectUserId) return <Mono value={alert.subjectUserId} shown={short(alert.subjectUserId, 18)} />
  const hash = alert.details?.identifierHash
  if (!hash) return null
  return (
    <span>
      <Mono value={hash} shown={short(hash)} />
      {alert.details?.emailDomain ? ` @${alert.details.emailDomain}` : ''}
    </span>
  )
}

/** The latest `account.suspended` events: accounts the server disabled by itself, and why. */
function Suspensions({ rows }: { rows: AlertRow[] }) {
  if (rows.length === 0) return null
  return (
    <div className="border-t border-[var(--border)]">
      <div className="px-4 py-2.5 border-b border-[var(--border)]">
        <div className="flex items-center gap-2 text-[var(--text)]">
          <UserX className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          <span className="text-xs font-medium">Accounts suspended automatically</span>
          <span className="text-[11px] text-[var(--text-muted)]">{rows.length} shown</span>
        </div>
        <p className="mt-0.5 text-[11px] text-[var(--text-faint)]">
          New accounts with no proven contact that an alert was about. Users → Enable gives one back.
        </p>
      </div>
      <ul>
        {rows.map((row) => {
          const rule = row.details?.rule ?? 'unknown'
          return (
            <li
              key={row.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 border-b border-[var(--border)] last:border-b-0 text-[11px] text-[var(--text-muted)]"
            >
              <Badge variant="danger">Suspended</Badge>
              <span>{ALERT_RULE_LABELS[rule] ?? rule}</span>
              <span className="tabular-nums text-[var(--text)]">
                {row.details?.count ?? '—'} (threshold {row.details?.threshold ?? '—'})
              </span>
              {subjectOf(row)}
              <span className="ml-auto" title={new Date(row.ts).toLocaleString()}>
                {formatRelative(row.ts)}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The latest `security.alert` events: what the evaluator found over a threshold, once per wave. */
export function AlertsPanel({ alerts, suspensions }: { alerts: AlertRow[]; suspensions: AlertRow[] }) {
  return (
    <div className="bg-[var(--bg-elevated)] border border-[var(--border)] rounded-lg overflow-hidden">
      <div className="px-4 py-2.5 border-b border-[var(--border)]">
        <div className="flex items-center gap-2 text-[var(--text)]">
          <BellRing className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          <span className="text-xs font-medium">Recent alerts</span>
          <span className="text-[11px] text-[var(--text-muted)]">{alerts.length} shown</span>
        </div>
        <p className="mt-0.5 text-[11px] text-[var(--text-faint)]">
          Raised when a count passes its threshold (Settings → Security alerts), once per wave. Not
          limited to the window above.
        </p>
      </div>
      {alerts.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">No alerts yet.</div>
      ) : (
        <ul>
          {alerts.map((alert) => {
            const rule = alert.details?.rule ?? 'unknown'
            return (
              <li
                key={alert.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 border-b border-[var(--border)] last:border-b-0 text-[11px] text-[var(--text-muted)]"
              >
                <Badge variant="warning">{ALERT_RULE_LABELS[rule] ?? rule}</Badge>
                <span className="tabular-nums text-[var(--text)]">
                  {alert.details?.count ?? '—'} (threshold {alert.details?.threshold ?? '—'})
                </span>
                {subjectOf(alert)}
                {alert.details?.suspension ? (
                  <span>
                    {SUSPENSION_LABELS[alert.details.suspension] ?? alert.details.suspension}
                  </span>
                ) : null}
                <span className="ml-auto" title={new Date(alert.ts).toLocaleString()}>
                  {formatRelative(alert.ts)}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <Suspensions rows={suspensions} />
    </div>
  )
}
