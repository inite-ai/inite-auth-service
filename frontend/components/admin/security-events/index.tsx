'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import { AtSign, ListTree, Loader2, Network, RefreshCw, UserPlus, UserX } from 'lucide-react'
import toast from 'react-hot-toast'
import api from '@/lib/api'
import { SkeletonRow } from '@/components/ui'
import { Segmented } from '../form-controls'
import { AlertsPanel } from './alerts-panel'
import { BurstTable } from './burst-table'
import {
  ACCOUNT_COLUMNS,
  BREAKDOWN_COLUMNS,
  MAILBOX_COLUMNS,
  NEW_ACCOUNT_COLUMNS,
  SOURCE_COLUMNS,
} from './columns'
import { BurstWindow, Bursts, EMPTY_BURSTS, WINDOWS } from './types'
import { failure } from '../failure'

const BASE = '/admin/security-events'

function Tile({ label, value, hint }: { label: string; value: number; hint: string }) {
  return (
    <div className="bg-[var(--bg-elevated)] border border-[var(--border)] rounded-lg p-4">
      <div className="text-xs font-medium text-[var(--text-muted)]">{label}</div>
      <div className="mt-2 text-2xl font-semibold text-[var(--text)] tracking-tight tabular-nums">
        {value.toLocaleString()}
      </div>
      <div className="mt-1 text-[11px] text-[var(--text-faint)]">{hint}</div>
    </div>
  )
}

/**
 * Admin → Security events: where refused attempts come from, which mailbox
 * many addresses are trying, which new account signs in from many places,
 * which account is being refused, and at which door for which reason, over a
 * window; and the alerts raised from the same counts.
 */
export default function SecurityEventsSection({ accessToken }: { accessToken: string }) {
  const [span, setSpan] = useState<BurstWindow>('1h')
  const [sourceKind, setSourceKind] = useState<'network' | 'address'>('network')
  const [data, setData] = useState<Bursts>(EMPTY_BURSTS)
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)

  const config = useMemo(
    () => ({ headers: { Authorization: `Bearer ${accessToken}` } }),
    [accessToken],
  )

  const load = useCallback(async () => {
    setLoading(true)
    const bursts = (name: string, more = '') =>
      api.get(`${BASE}/bursts/${name}?window=${span}&limit=20${more}`, config)
    try {
      const [networks, addresses, mailboxes, newAccounts, accounts, breakdown, alerts, suspensions] =
        await Promise.all([
          bursts('sources', '&by=network'),
          bursts('sources', '&by=address'),
          bursts('mailboxes'),
          bursts('new-accounts'),
          bursts('accounts', '&min=3'),
          bursts('breakdown'),
          api.get(`${BASE}?event=security.alert&limit=10`, config),
          api.get(`${BASE}?event=account.suspended&limit=10`, config),
        ])
      setData({
        networks: networks.data.rows,
        addresses: addresses.data.rows,
        mailboxes: mailboxes.data.rows,
        newAccounts: newAccounts.data.rows,
        accounts: accounts.data.rows,
        breakdown: breakdown.data.rows,
        signups: breakdown.data.signups,
        alerts: alerts.data.rows,
        suspensions: suspensions.data.rows,
      })
      setLoaded(true)
    } catch (err) {
      toast.error(failure('Failed to load security events', err))
    } finally {
      setLoading(false)
    }
  }, [config, span])

  useEffect(() => {
    load()
  }, [load])

  if (!loaded && loading) {
    return (
      <div className="space-y-2">
        {[...Array(6)].map((_, i) => (
          <SkeletonRow key={i} />
        ))}
      </div>
    )
  }

  const refused = data.breakdown.reduce((sum, row) => sum + row.refused, 0)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-[var(--text)]">Bursts</h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            Counts over the security events of the window. A mailbox is shown as a keyed hash and
            its domain; an IPv6 address counts as its /64.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Segmented
            value={span}
            options={WINDOWS.map((value) => ({ value, label: value }))}
            onChange={setSpan}
          />
          <button
            type="button"
            onClick={load}
            disabled={loading}
            title="Refresh"
            className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40 transition-colors"
          >
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Tile label="Refusals" value={refused} hint="every door, tokens and limits included" />
        <Tile
          label="Sign-up addresses"
          value={data.signups.addresses}
          hint={`${data.signups.networks.toLocaleString()} networks`}
        />
        <Tile label="Accounts created" value={data.signups.created} hint="every sign-up method" />
        <Tile
          label="Sign-ups refused"
          value={Math.max(0, data.signups.attempts - data.signups.created)}
          hint="no account was created"
        />
      </div>

      <AlertsPanel alerts={data.alerts} suspensions={data.suspensions} />

      <BurstTable
        title="Sources of refused attempts"
        hint="Refused sign-ins, sign-ups, codes, links, resets and limit hits, by where they came from."
        icon={Network}
        columns={SOURCE_COLUMNS}
        rows={sourceKind === 'network' ? data.networks : data.addresses}
        rowKey={(row) => row.source}
        empty="No refused attempts in this window."
        actions={
          <Segmented
            value={sourceKind}
            options={[
              { value: 'network', label: 'Networks' },
              { value: 'address', label: 'Addresses' },
            ]}
            onChange={setSourceKind}
          />
        }
      />
      <BurstTable
        title="Mailboxes tried from several addresses"
        hint="One mailbox (or wallet) that two or more addresses tried, let through or not."
        icon={AtSign}
        columns={MAILBOX_COLUMNS}
        rows={data.mailboxes}
        rowKey={(row) => row.identifierHash}
        empty="No mailbox was tried from more than one address in this window."
      />
      <BurstTable
        title="New accounts signing in from several addresses"
        hint="Accounts created in the last 7 days with sign-ins from two or more addresses in the window."
        icon={UserPlus}
        columns={NEW_ACCOUNT_COLUMNS}
        rows={data.newAccounts}
        rowKey={(row) => row.subjectUserId}
        empty="No new account signed in from more than one address in this window."
      />
      <BurstTable
        title="Accounts with refused attempts"
        hint="Existing accounts with three or more refused attempts in the window."
        icon={UserX}
        columns={ACCOUNT_COLUMNS}
        rows={data.accounts}
        rowKey={(row) => row.subjectUserId}
        empty="No account had three refused attempts in this window."
      />
      <BurstTable
        title="Refusals by door and reason"
        hint="Every refusal and failure of the window, by event, door and reason code."
        icon={ListTree}
        columns={BREAKDOWN_COLUMNS}
        rows={data.breakdown}
        rowKey={(row) => `${row.event}|${row.door}|${row.reason}`}
        empty="Nothing was refused in this window."
      />
    </div>
  )
}
