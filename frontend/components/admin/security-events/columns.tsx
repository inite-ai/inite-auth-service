'use client'

import { Badge } from '@/components/ui'
import { formatRelative } from '../form-controls'
import { BurstColumn, Mono } from './burst-table'
import {
  AccountRefusals,
  MailboxBurst,
  NewAccountBurst,
  RefusalBreakdown,
  SourceBurst,
  short,
} from './types'

const when = (iso: string) => <span title={new Date(iso).toLocaleString()}>{formatRelative(iso)}</span>
const chips = (values: string[]) =>
  values.length === 0 ? (
    '—'
  ) : (
    <span className="inline-flex flex-wrap gap-1">
      {values.map((value) => (
        <Badge key={value} mono>
          {value}
        </Badge>
      ))}
    </span>
  )
const account = (id: string) => <Mono value={id} shown={short(id, 18)} />

export const SOURCE_COLUMNS: BurstColumn<SourceBurst>[] = [
  { label: 'Source', cell: (r) => <Mono value={r.source} /> },
  { label: 'Refused', numeric: true, cell: (r) => r.refused.toLocaleString() },
  { label: 'Addresses', numeric: true, cell: (r) => r.addresses.toLocaleString() },
  { label: 'Mailboxes tried', numeric: true, cell: (r) => r.identifiers.toLocaleString() },
  { label: 'Accounts tried', numeric: true, cell: (r) => r.accounts.toLocaleString() },
  { label: 'Last', cell: (r) => when(r.lastAt) },
]

export const MAILBOX_COLUMNS: BurstColumn<MailboxBurst>[] = [
  {
    label: 'Mailbox (hash)',
    cell: (r) => <Mono value={r.identifierHash} shown={short(r.identifierHash)} />,
  },
  { label: 'Domain', cell: (r) => r.emailDomain ?? (r.identifierKind === 'wallet' ? 'wallet' : '—') },
  {
    label: 'Account',
    cell: (r) =>
      r.subjectUserId ? account(r.subjectUserId) : <Badge variant="neutral">no account</Badge>,
  },
  { label: 'Addresses', numeric: true, cell: (r) => r.addresses.toLocaleString() },
  { label: 'Networks', numeric: true, cell: (r) => r.networks.toLocaleString() },
  { label: 'Attempts', numeric: true, cell: (r) => r.attempts.toLocaleString() },
  { label: 'Refused', numeric: true, cell: (r) => r.refused.toLocaleString() },
  { label: 'Last', cell: (r) => when(r.lastAt) },
]

export const NEW_ACCOUNT_COLUMNS: BurstColumn<NewAccountBurst>[] = [
  { label: 'Account', cell: (r) => account(r.subjectUserId) },
  { label: 'Created', cell: (r) => when(r.createdAt) },
  { label: 'Addresses', numeric: true, cell: (r) => r.addresses.toLocaleString() },
  { label: 'Networks', numeric: true, cell: (r) => r.networks.toLocaleString() },
  { label: 'Sign-ins', numeric: true, cell: (r) => r.signIns.toLocaleString() },
  { label: 'Last', cell: (r) => when(r.lastAt) },
]

export const ACCOUNT_COLUMNS: BurstColumn<AccountRefusals>[] = [
  { label: 'Account', cell: (r) => account(r.subjectUserId) },
  { label: 'Refused', numeric: true, cell: (r) => r.refused.toLocaleString() },
  { label: 'Addresses', numeric: true, cell: (r) => r.addresses.toLocaleString() },
  { label: 'Networks', numeric: true, cell: (r) => r.networks.toLocaleString() },
  { label: 'Doors', cell: (r) => chips(r.doors) },
  { label: 'Reasons', cell: (r) => chips(r.reasons) },
  { label: 'Last', cell: (r) => when(r.lastAt) },
]

export const BREAKDOWN_COLUMNS: BurstColumn<RefusalBreakdown>[] = [
  {
    label: 'Event',
    cell: (r) => (
      <Badge variant="danger" mono>
        {r.event}
      </Badge>
    ),
  },
  { label: 'Door', cell: (r) => r.door ?? '—' },
  { label: 'Reason', cell: (r) => (r.reason ? <Mono value={r.reason} /> : '—') },
  { label: 'Count', numeric: true, cell: (r) => r.refused.toLocaleString() },
  { label: 'Addresses', numeric: true, cell: (r) => r.addresses.toLocaleString() },
  { label: 'Networks', numeric: true, cell: (r) => r.networks.toLocaleString() },
]
