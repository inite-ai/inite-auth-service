/** What GET /v1/admin/security-events/bursts/* answer with (src/security-events/contracts/bursts.ts). */

export interface SourceBurst {
  source: string
  refused: number
  addresses: number
  identifiers: number
  accounts: number
  lastAt: string
}

/** A mailbox is its keyed hash and its domain: the address itself is never stored. */
export interface MailboxBurst {
  identifierHash: string
  identifierKind: string | null
  emailDomain: string | null
  subjectUserId: string | null
  addresses: number
  networks: number
  attempts: number
  refused: number
  lastAt: string
}

export interface NewAccountBurst {
  subjectUserId: string
  createdAt: string
  addresses: number
  networks: number
  signIns: number
  lastAt: string
}

export interface AccountRefusals {
  subjectUserId: string
  refused: number
  addresses: number
  networks: number
  doors: string[]
  reasons: string[]
  lastAt: string
}

export interface RefusalBreakdown {
  event: string
  door: string | null
  reason: string | null
  refused: number
  addresses: number
  networks: number
}

export interface SignupBurst {
  addresses: number
  networks: number
  attempts: number
  created: number
}

/** A `security.alert` row of GET /v1/admin/security-events. */
export interface AlertRow {
  id: string
  ts: string
  subjectUserId: string | null
  details: {
    rule?: string
    count?: number
    threshold?: number
    windowSeconds?: number
    identifierHash?: string
    emailDomain?: string
  } | null
}

export interface Bursts {
  networks: SourceBurst[]
  addresses: SourceBurst[]
  mailboxes: MailboxBurst[]
  newAccounts: NewAccountBurst[]
  accounts: AccountRefusals[]
  breakdown: RefusalBreakdown[]
  signups: SignupBurst
  alerts: AlertRow[]
}

export const EMPTY_BURSTS: Bursts = {
  networks: [],
  addresses: [],
  mailboxes: [],
  newAccounts: [],
  accounts: [],
  breakdown: [],
  signups: { addresses: 0, networks: 0, attempts: 0, created: 0 },
  alerts: [],
}

/** The windows the view offers; the API takes any duration from 1m to 7d. */
export const WINDOWS = ['10m', '1h', '24h', '7d'] as const
export type BurstWindow = (typeof WINDOWS)[number]

/** What each alert rule says, for the list of recent alerts. */
export const ALERT_RULE_LABELS: Record<string, string> = {
  signup_burst: 'Sign-ups from many addresses',
  same_mailbox_many_addresses: 'One mailbox tried from many addresses',
  new_account_many_addresses: 'A new account signed in from many addresses',
  existing_account_refusals: 'Many refused attempts on one account',
}

/** A long id or hash, shortened for a table cell; the full value is the cell's title. */
export function short(value: string, keep = 12): string {
  return value.length > keep + 1 ? `${value.slice(0, keep)}…` : value
}
