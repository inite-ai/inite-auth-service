'use client'

import { useState, useEffect, useCallback } from 'react'
import {
  BarChart3,
  Users,
  AppWindow,
  Building2,
  KeyRound,
  Radio,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
  FileSearch,
  ShieldAlert,
  Loader2,
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import api from '@/lib/api'
import { authStorage } from '@/lib/authStorage'
import { AppHeader } from '@/components/AppHeader'
import {
  StatsSection,
  UsersSection,
  OAuthClientsSection,
  OrganizationsSection,
  ApiKeysSection,
  SsfStreamsSection,
  FederationSection,
  SamlSection,
  SettingsSection,
  AuditLogSection,
  SecurityEventsSection,
} from '@/components/admin'
import OperatorStepUp from '@/components/admin/OperatorStepUp'
import { problemOfError } from '@/lib/problem'
import { reasonOf } from './failure'
import { Button } from '@/components/ui'

/** When the token should be replaced: 90 s before its `exp` (ms from now). */
function refreshDelay(token: string): number | null {
  try {
    const { exp } = JSON.parse(atob(token.split('.')[1]))
    return typeof exp === 'number' ? Math.max(5_000, exp * 1000 - Date.now() - 90_000) : null
  } catch {
    return null
  }
}

type Tab =
  | 'stats'
  | 'users'
  | 'clients'
  | 'orgs'
  | 'apikeys'
  | 'signals'
  | 'connections'
  | 'saml'
  | 'audit'
  | 'security'
  | 'settings'

const tabs: { key: Tab; label: string; icon: typeof BarChart3 }[] = [
  { key: 'stats', label: 'Dashboard', icon: BarChart3 },
  { key: 'users', label: 'Users', icon: Users },
  { key: 'clients', label: 'OAuth Clients', icon: AppWindow },
  { key: 'orgs', label: 'Organizations', icon: Building2 },
  { key: 'apikeys', label: 'API Keys', icon: KeyRound },
  { key: 'signals', label: 'Shared Signals', icon: Radio },
  { key: 'connections', label: 'Connections', icon: Plug },
  { key: 'saml', label: 'SAML SSO', icon: ShieldCheck },
  { key: 'audit', label: 'Audit Log', icon: FileSearch },
  { key: 'security', label: 'Security Events', icon: ShieldAlert },
  { key: 'settings', label: 'Settings', icon: SlidersHorizontal },
]

/** The admin console. Rendered by app/admin/page.tsx, behind its gate. */
export default function AdminConsole() {
  const [activeTab, setActiveTab] = useState<Tab>('stats')
  const [stats, setStats] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [accessToken, setAccessToken] = useState('')
  // The server asked for a passkey step-up (OPERATOR_REQUIRES_PASSKEY).
  const [needsPasskey, setNeedsPasskey] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)
  const router = useRouter()

  const loadAdmin = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    setDenied(false)
    try {
      let token = authStorage.getValidToken()

      if (!token) {
        try {
          const sessionRes = await api.get('/auth/session/me', {
            withCredentials: true,
          })
          if (sessionRes.data.authenticated && sessionRes.data.access_token) {
            token = sessionRes.data.access_token as string
            authStorage.save({
              accessToken: sessionRes.data.access_token,
              userId: sessionRes.data.user.id,
            })
          }
        } catch {
          // Session check failed
        }
      }

      if (!token) {
        router.push('/login')
        return
      }

      setAccessToken(token)
      const config = { headers: { Authorization: `Bearer ${token}` } }

      // Check admin access by loading stats
      const statsRes = await api.get('/admin/stats', config)
      setStats(statsRes.data)
      setNeedsPasskey(false)
    } catch (error: any) {
      if (problemOfError(error).code === 'passkey_step_up_required') {
        setNeedsPasskey(true)
      } else if (error.response?.status === 403) {
        // Said on the page, not in a toast on the way out: an operator whose
        // session is not a passkey one is refused the same way, and needs to know.
        setDenied(true)
      } else if (error.response?.status === 401) {
        authStorage.clear()
        router.push('/login')
      } else {
        // A restart or a dropped connection is not a reason to leave the console.
        setLoadError(reasonOf(error))
      }
    } finally {
      setLoading(false)
    }
  }, [router])

  useEffect(() => {
    loadAdmin()
  }, [loadAdmin])

  // An operator's token is short-lived: take a new one from the session
  // shortly before it expires, so the panel keeps working.
  useEffect(() => {
    const delay = accessToken ? refreshDelay(accessToken) : null
    if (delay === null) return
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.get('/auth/session/me')
        if (!data.authenticated || !data.access_token) return
        authStorage.save({ accessToken: data.access_token, userId: data.user?.id })
        setAccessToken(data.access_token)
      } catch {
        // The next admin call answers 401 and the page sends the person to sign in.
      }
    }, delay)
    return () => clearTimeout(timer)
  }, [accessToken])

  if (needsPasskey) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <AppHeader context="Admin" />
        <OperatorStepUp onDone={loadAdmin} />
      </div>
    )
  }

  if (denied) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <AppHeader context="Admin" />
        <div role="alert" className="max-w-md mx-auto px-4 py-24 text-center">
          <h1 className="text-lg font-semibold text-[var(--text)]">This session cannot open the admin console</h1>
          <p className="mt-2 text-sm text-[var(--text-muted)]">
            The account has no admin role, or it is an operator account signed in without its passkey. Operators: sign
            out and sign in again with your passkey.
          </p>
          <div className="mt-6 flex justify-center gap-2">
            <Button onClick={loadAdmin}>Try again</Button>
            <Button variant="secondary" onClick={() => router.push('/account')}>
              Back to account
            </Button>
          </div>
        </div>
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <AppHeader context="Admin" />
        <div role="alert" className="max-w-md mx-auto px-4 py-24 text-center">
          <h1 className="text-lg font-semibold text-[var(--text)]">The admin console did not load</h1>
          <p className="mt-2 text-sm text-[var(--text-muted)]">Reason: {loadError}.</p>
          <div className="mt-6 flex justify-center gap-2">
            <Button onClick={loadAdmin}>Try again</Button>
            <Button variant="secondary" onClick={() => router.push('/account')}>
              Back to account
            </Button>
          </div>
        </div>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <AppHeader context="Admin" />
        <div className="flex items-center justify-center py-32">
          <Loader2 className="w-5 h-5 text-[var(--text-faint)] animate-spin" />
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader user={{ id: '', email: 'admin', metadata: { isSuperadmin: true } }} context="Admin" />
      <div className="max-w-6xl mx-auto px-4 py-6">
        <div className="mb-6">
          <h1 className="text-xl font-semibold text-[var(--text)] tracking-tight">
            Admin
          </h1>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            Users, OAuth clients, organizations, and audit log.
          </p>
        </div>

        {/* Tabs — underline-style, Linear pattern. */}
        <div className="border-b border-[var(--border)] mb-6">
          <div className="flex gap-1 -mb-px overflow-x-auto">
            {tabs.map((tab) => {
              const active = activeTab === tab.key
              const Icon = tab.icon
              return (
                <button
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  className={`h-9 px-3 inline-flex items-center gap-1.5 text-sm whitespace-nowrap border-b-2 transition-colors ${
                    active
                      ? 'text-[var(--text)] border-[var(--accent)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)] border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                </button>
              )
            })}
          </div>
        </div>

        {/* Content */}
        <div>
          {activeTab === 'stats' && stats && <StatsSection stats={stats} />}
          {activeTab === 'users' && <UsersSection accessToken={accessToken} />}
          {activeTab === 'clients' && (
            <OAuthClientsSection accessToken={accessToken} />
          )}
          {activeTab === 'orgs' && (
            <OrganizationsSection accessToken={accessToken} />
          )}
          {activeTab === 'apikeys' && <ApiKeysSection accessToken={accessToken} />}
          {activeTab === 'signals' && (
            <SsfStreamsSection accessToken={accessToken} />
          )}
          {activeTab === 'connections' && (
            <FederationSection accessToken={accessToken} />
          )}
          {activeTab === 'saml' && <SamlSection accessToken={accessToken} />}
          {activeTab === 'audit' && <AuditLogSection accessToken={accessToken} />}
          {activeTab === 'security' && (
            <SecurityEventsSection accessToken={accessToken} />
          )}
          {activeTab === 'settings' && (
            <SettingsSection accessToken={accessToken} />
          )}
        </div>
      </div>
    </div>
  )
}
