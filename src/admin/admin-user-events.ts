import type { SecurityEvent } from '../security-events/catalogue';

/** The platform roles a `users.metadata` holds. */
export const rolesOf = (metadata: unknown): string[] => {
  const roles = (metadata as { roles?: unknown } | null)?.roles;
  return Array.isArray(roles) ? roles.filter((r): r is string => typeof r === 'string') : [];
};

/** An operator's action on an account, as the event written with it (must-write.ts). */
export function userAction(
  action: string,
  on: { userId: string; actor?: string | null },
  details: SecurityEvent['details'],
): SecurityEvent {
  return {
    event: 'admin.action',
    action,
    actor: { kind: 'operator', userId: on.actor ?? null },
    subjectUserId: on.userId,
    targetType: 'user',
    targetId: on.userId,
    details,
  };
}

interface UserEdit {
  email?: string;
  emailVerified?: boolean;
  metadata?: Record<string, unknown>;
}

/**
 * An operator's edit of an account. Which fields, never their content: a
 * name and an address are personal data. Roles are the exception, and
 * `metadata` can carry them.
 */
export function userUpdated(
  before: { did: string | null; email: string | null; emailVerified: boolean; metadata: unknown },
  edit: UserEdit,
  on: { userId: string; actor?: string | null; written: string[] },
): SecurityEvent {
  const rolesAfter = edit.metadata && 'roles' in edit.metadata ? rolesOf(edit.metadata) : null;
  return userAction('admin.user.updated', on, {
    sub: before.did,
    fields: on.written.filter((field) => field !== 'metadata'),
    metadataKeys: Object.keys(edit.metadata ?? {}),
    emailChanged: edit.email !== undefined && edit.email !== before.email,
    ...(edit.emailVerified === undefined
      ? {}
      : { emailVerifiedOld: before.emailVerified, emailVerifiedNew: edit.emailVerified }),
    ...(rolesAfter ? { oldRoles: rolesOf(before.metadata), newRoles: rolesAfter } : {}),
  });
}
