import type { SecurityEvent } from './catalogue';

/** What OAuthAuditService.record is called with (audit/oauth-audit.service.ts). */
export interface AuditEntry {
  event: string;
  clientId?: string | null;
  sub?: string | null;
  scopes?: string[];
  audience?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  success: boolean;
  metadata?: Record<string, unknown>;
}

/**
 * Audit names that are not mapped: the catalogue event for them is emitted
 * where it happens, with the door and the account (sign-in-events.interceptor.ts,
 * oauth/granted-scope.ts), and a second copy from here would count it twice.
 */
const EMITTED_ELSEWHERE = new Set([
  'auth.login.password',
  'auth.login.failed',
  'token.scopes_withheld.no_organisation',
]);

/** Names an operator's action is audited under today. */
const ADMIN_ACTION = /^(admin|client|api_key|federation|saml|scim|ssf)\./;

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

function common(entry: AuditEntry) {
  const metadata = entry.metadata ?? {};
  const agentId = text(metadata.agentId) ?? text(metadata.agentDid);
  const userId = text(metadata.userId);
  return {
    clientId: entry.clientId ?? null,
    audience: entry.audience ?? null,
    subjectUserId: userId,
    ip: entry.ip ?? undefined,
    userAgent: entry.userAgent ?? undefined,
    // A token that carries `act`: the agent, and the person whose authority it used.
    ...(agentId
      ? {
          actor: {
            kind: 'agent' as const,
            agentId,
            clientId: entry.clientId ?? null,
            onBehalfOfUserId: userId,
            grantId: text(metadata.grantId),
          },
        }
      : {}),
    details: {
      ...metadata,
      // `sub` is a DID or a client id: the pseudonym the audit trail already keeps.
      sub: entry.sub ?? undefined,
      scopes: entry.scopes?.length ? entry.scopes : undefined,
    } as SecurityEvent['details'],
  };
}

/** `token.failed.refresh_reuse` → `refresh_reuse`. */
const suffix = (name: string, prefix: string): string => name.slice(prefix.length) || 'unspecified';

function tokenEvent(entry: AuditEntry): SecurityEvent | null {
  const name = entry.event;
  const base = common(entry);
  if (name.startsWith('token.issued.'))
    return { ...base, event: 'token.issued', grant: suffix(name, 'token.issued.') };
  if (name === 'token.refreshed' || name.startsWith('token.refreshed.')) {
    return {
      ...base,
      event: 'token.refreshed',
      details: { ...base.details, variant: suffix(name, 'token.refreshed.') },
    };
  }
  if (name.startsWith('token.failed.'))
    return { ...base, event: 'token.refused', reason: suffix(name, 'token.failed.') };
  if (name.startsWith('resource.failed.')) {
    return {
      ...base,
      event: 'token.refused',
      reason: `resource_${suffix(name, 'resource.failed.')}`,
    };
  }
  return null;
}

function accountEvent(entry: AuditEntry): SecurityEvent | null {
  if (entry.event.startsWith('passkey.')) return passkeyEvent(entry);
  const base = common(entry);
  const actor = text(entry.metadata?.actor);
  const subjectUserId = base.subjectUserId;
  if (!subjectUserId) return null;
  const by = { kind: 'operator' as const, userId: actor };
  if (entry.event === 'admin.user.disabled')
    return { ...base, event: 'account.disabled', subjectUserId, actor: by };
  if (entry.event === 'admin.user.enabled')
    return { ...base, event: 'account.enabled', subjectUserId, actor: by };
  return null;
}

/** `passkey.added` / `passkey.removed` (auth/passkey-notice.service.ts): the account acting on itself. */
function passkeyEvent(entry: AuditEntry): SecurityEvent | null {
  if (entry.event !== 'passkey.added' && entry.event !== 'passkey.removed') return null;
  const base = common(entry);
  const subjectUserId = base.subjectUserId;
  if (!subjectUserId) return null;
  return {
    ...base,
    event: entry.event,
    door: 'passkey',
    subjectUserId,
    actor: { kind: 'person', userId: subjectUserId },
    targetType: 'passkey',
    targetId: text(entry.metadata?.passkeyId),
  };
}

/**
 * The security event an existing audit call stands for. Every audited action
 * reaches the emitter through here without its call site changing, and under
 * the catalogue's name: `token.issued.authorization_code` is `token.issued`
 * with `grant: authorization_code`, `token.failed.*` is `token.refused` with
 * the reason, an operator's action is `admin.action`. What has no entry of
 * its own yet is kept under its audit name as `audit.recorded`.
 */
export function securityEventFromAudit(entry: AuditEntry): SecurityEvent | null {
  const name = entry.event;
  if (EMITTED_ELSEWHERE.has(name)) return null;
  const mapped = tokenEvent(entry) ?? accountEvent(entry);
  if (mapped) return mapped;
  const base = common(entry);
  if (name.startsWith('auth.flood.')) return { ...base, event: 'rate_limit.hit', bucket: name };
  if (name === 'client.created' && entry.clientId) {
    return {
      ...base,
      event: 'client.registered',
      clientId: entry.clientId,
      via: 'admin',
      actor: operator(entry),
    };
  }
  if (ADMIN_ACTION.test(name)) {
    return {
      ...base,
      event: 'admin.action',
      action: name,
      failed: !entry.success,
      actor: operator(entry),
      targetType: targetTypeOf(name),
      targetId: text(entry.metadata?.key) ?? base.subjectUserId ?? entry.clientId ?? null,
    };
  }
  return { ...base, event: 'audit.recorded', name, failed: !entry.success };
}

/** The audit trail names the operator in `metadata.actor`, or in `sub` when the row is about a setting or a client. */
function operator(entry: AuditEntry) {
  return { kind: 'operator' as const, userId: text(entry.metadata?.actor) ?? entry.sub ?? null };
}

function targetTypeOf(name: string): string {
  if (name.startsWith('admin.settings.')) return 'setting';
  if (name.startsWith('admin.user.')) return 'user';
  return name.split('.')[0] ?? 'unknown';
}
