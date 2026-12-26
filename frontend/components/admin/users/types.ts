// Relative "3m ago" formatting is shared across admin tables.
export { formatRelative } from '../form-controls'

export type AdminTier = 'superadmin' | 'superadmin_by_flag' | 'company' | 'unscoped'

export interface UserRow {
  id: string
  name?: string | null
  email?: string | null
  emailVerified?: boolean
  did?: string
  bio?: string | null
  location?: string | null
  profession?: string | null
  /** The language the account's mail is written in; the person sets it, the console only shows it. */
  locale?: string | null
  twoFactorEnabled?: boolean
  createdAt: string
  /** What the account is in the console (the server's reading of its metadata). */
  adminTier?: AdminTier | null
  metadata?: {
    roles?: string[]
    [key: string]: any
  }
}

export interface UserDetails extends UserRow {
  passkeys?: any[]
  wallets?: any[]
  stats?: {
    totalPasskeys: number
    totalWallets: number
    activeSessions: number
  }
}

export type RoleFilter = 'all' | 'admin' | 'user'
