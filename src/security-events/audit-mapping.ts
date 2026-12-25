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
  /**
   * For a token event: the person the grant is bound to and the audience
   * of what was issued. Read here only; it is not part of the audit row.
   */
  principal?: { userId?: string | null; audience?: string | null };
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

/**
 * Who a token event is by. An agent names itself and whose authority it
 * used; a grant bound to a person is that person's, through the client; a
 * grant with a client and no person (client_credentials, a refused client
 * authentication) is a machine's. Only a request that named no client at all
 * is anonymous.
 */
function actorOf(entry: AuditEntry, userId: string | null): SecurityEvent['actor'] {
  const metadata = entry.metadata ?? {};
  const agentId = text(metadata.agentId) ?? text(metadata.agentDid);
  const clientId = entry.clientId ?? null;
  if (agentId) {
    return {
      kind: 'agent',
      agentId,
      clientId,
      onBehalfOfUserId: userId,
      grantId: text(metadata.grantId),
    };
  }
  if (!/^(token|resource)\./.test(entry.event)) return undefined;
  if (userId) return { kind: 'person', userId, clientId };
  return clientId ? { kind: 'machine', clientId } : undefined;
}

function detailsOf(entry: AuditEntry): SecurityEvent['details'] {
  const metadata = entry.metadata ?? {};
  return {
    ...metadata,
    // `sub` is a DID or a client id: the pseudonym the audit trail already keeps.
    sub: entry.sub ?? undefined,
    scopes: entry.scopes?.length ? entry.scopes : undefined,
    grant: text(metadata.grantType) ?? undefined,
  } as SecurityEvent['details'];
}

function common(entry: AuditEntry) {
  const userId = text(entry.metadata?.userId) ?? text(entry.principal?.userId);
  const actor = actorOf(entry, userId);
  return {
    clientId: entry.clientId ?? null,
    audience: entry.audience ?? text(entry.principal?.audience),
    subjectUserId: userId,
    ip: entry.ip ?? undefined,
    userAgent: entry.userAgent ?? undefined,
    ...(actor ? { actor } : {}),
    details: detailsOf(entry),
  };
}

/** A limit that held: which one, and at which door when the audit says. */
function floodEvent(entry: AuditEntry, base: ReturnType<typeof common>): SecurityEvent {
  return {
    ...base,
    event: 'rate_limit.hit',
    bucket: entry.event,
    reason: floodReason(entry.event),
    door: text(entry.metadata?.door) ?? undefined,
  };
}

/** The limit an `auth.flood.*` audit name stands for. */
function floodReason(name: string): string {
  if (name === 'auth.flood.signup_ceiling') return 'signup_global_limit';
  if (name.startsWith('auth.flood.subnet_blocked')) return 'subnet_limit';
  return 'rate_limited';
}

/** `token.failed.refresh_reuse` → `refresh_reuse`. */
const suffix = (name: string, prefix: string): string => name.slice(prefix.length) || 'unspecified';

function tokenEvent(entry: AuditEntry): SecurityEvent | null {
  const name = entry.event;
  const base = common(entry);
  if (name === 'token.failed.refresh_reuse') {
    return {
      ...base,
      event: 'token.refresh.reuse_detected',
      reason: 'refresh_reuse',
      details: { ...base.details, familyRevoked: true },
    };
  }
  if (name.startsWith('token.issued.'))
    return { ...base, event: 'token.issued', grant: suffix(name, 'token.issued.') };
  if (name === 'token.refreshed' || name.startsWith('token.refreshed.')) {
    return {
      ...base,
      event: 'token.refreshed',
      details: {
        ...base.details,
        grant: 'refresh_token',
        variant: suffix(name, 'token.refreshed.'),
      },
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

/** Audit names of an operator's action on a client that have a catalogue event of the same meaning. */
const CLIENT_EVENTS = {
  'client.updated': 'client.updated',
  'client.deactivated': 'client.updated',
  'client.secret_rotated': 'client.secret_rotated',
  'client.deleted': 'client.deleted',
  'client.suspended': 'client.suspended',
  'client.resumed': 'client.resumed',
} as const;

/** Application-organisation audit names (app-orgs), whatever prefix they carry. */
const MEMBERSHIP_EVENTS = {
  member_upsert: 'membership.role_changed',
  member_accept: 'membership.added',
  member_remove: 'membership.removed',
  owner_transfer: 'org.owner_transferred',
  'membership.customer.created': 'membership.added',
} as const;

const lastPart = (name: string): string => name.slice(name.lastIndexOf('.') + 1);

type Base = ReturnType<typeof common>;

function clientEvent(entry: AuditEntry, base: Base): SecurityEvent | null {
  const event = CLIENT_EVENTS[entry.event as keyof typeof CLIENT_EVENTS];
  if (!event || !entry.clientId) return null;
  return {
    ...base,
    event,
    clientId: entry.clientId,
    failed: !entry.success,
    actor: operator(entry),
    targetType: 'client',
    targetId: entry.clientId,
  };
}

function issuedOrRevoked(entry: AuditEntry, base: Base): SecurityEvent | null {
  const name = entry.event;
  if (name !== 'api_key.created' && name !== 'api_key.revoked') return null;
  return {
    ...base,
    event: name,
    failed: !entry.success,
    actor: operator(entry),
    targetType: 'api_key',
    targetId: text(entry.metadata?.keyId) ?? text(entry.metadata?.id) ?? base.subjectUserId,
  };
}

function membershipEvent(entry: AuditEntry, base: Base): SecurityEvent | null {
  const event =
    MEMBERSHIP_EVENTS[entry.event as keyof typeof MEMBERSHIP_EVENTS] ??
    MEMBERSHIP_EVENTS[lastPart(entry.event) as keyof typeof MEMBERSHIP_EVENTS];
  if (!event) return null;
  return {
    ...base,
    event,
    failed: !entry.success,
    targetType: 'organization',
    targetId: text(entry.metadata?.orgId) ?? text(entry.metadata?.slug),
  };
}

function removedEvent(entry: AuditEntry, base: Base): SecurityEvent | null {
  if (entry.event !== 'account.unverified.removed') return null;
  return { ...base, event: 'account.deleted', details: { ...base.details, cause: 'unverified_expired' } };
}

/** The catalogue's own event for an audited change to an account, a client, an API key or a membership. */
function changeEvent(entry: AuditEntry, base: Base): SecurityEvent | null {
  return (
    accountEvent(entry) ??
    clientEvent(entry, base) ??
    issuedOrRevoked(entry, base) ??
    membershipEvent(entry, base) ??
    removedEvent(entry, base)
  );
}

/**
 * The security event an existing audit call stands for. Every audited action
 * reaches the emitter through here without its call site changing, and under
 * the catalogue's name: `token.issued.authorization_code` is `token.issued`
 * with `grant: authorization_code`, `token.failed.*` is `token.refused` with
 * the reason, a change to a client, an API key or a membership is the
 * catalogue's event for it (`client.updated`, `api_key.revoked`,
 * `membership.removed`). Any other operator action is `admin.action`, and
 * what has no entry of its own yet is kept under its audit name as
 * `audit.recorded`.
 */
export function securityEventFromAudit(entry: AuditEntry): SecurityEvent | null {
  const name = entry.event;
  if (EMITTED_ELSEWHERE.has(name)) return null;
  const base = common(entry);
  const mapped = tokenEvent(entry) ?? changeEvent(entry, base);
  if (mapped) return mapped;
  if (name.startsWith('auth.flood.')) return floodEvent(entry, base);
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
