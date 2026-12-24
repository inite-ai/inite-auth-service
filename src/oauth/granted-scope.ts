import type { User } from '@prisma/client';
import type { OAuthAuditService } from '../audit/oauth-audit.service';
import type { SettingsService } from '../common/settings/settings.service';
import { userScope } from './admin-scopes';
import { entitledScope, worksInOrganisation } from './scope-entitlement';
import { emitSecurityEvent } from '../security-events/emit';

/** The security event and audit name of a product scope left out of a person's token. */
export const SCOPES_WITHHELD_EVENT = 'token.scopes_withheld.no_organisation';

interface Asked {
  user: User;
  clientId: string;
  scope: string;
  /** Set by a rotation: the refresh token this grant replaces. */
  rotatedFrom?: string;
}

/**
 * The scope a person's token carries: admin-level scopes by role
 * (admin-scopes.ts), product scopes only when the token names an
 * organisation the person works in (scope-entitlement.ts). Every user grant and every rotation
 * passes here, so the access token, the response's `scope` and the stored
 * refresh token all say the same. What is left out for want of an
 * organisation is said as a security event and in the audit trail, never to the caller
 * as an error: the sign-in completes.
 */
export function grantedScope(
  deps: { settings: SettingsService; audit?: OAuthAuditService },
  asked: Asked,
  org: { org?: string; orgRole?: string | null },
): string {
  const byRole = userScope(asked.scope, { user: asked.user, orgRole: org.orgRole });
  const { scope, dropped } = entitledScope(deps.settings, byRole, worksInOrganisation(org));
  if (dropped.length === 0) return scope;
  const refresh = Boolean(asked.rotatedFrom);
  emitSecurityEvent({
    event: SCOPES_WITHHELD_EVENT,
    subjectUserId: asked.user.id,
    actor: { kind: 'person', userId: asked.user.id, clientId: asked.clientId },
    clientId: asked.clientId,
    reason: 'no_organisation',
    details: { dropped, refresh },
  });
  // Best effort: a failed audit write must not fail the sign-in.
  void deps.audit
    ?.record({
      event: SCOPES_WITHHELD_EVENT,
      clientId: asked.clientId,
      sub: asked.user.did,
      scopes: dropped,
      success: false,
      metadata: { userId: asked.user.id, refresh },
    })
    .catch(() => undefined);
  return scope;
}
