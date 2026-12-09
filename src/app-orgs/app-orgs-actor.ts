/**
 * Rule 10 of app-orgs.ts: who may change whom. When a product writes on a
 * person's behalf it names that person (the actor, by DID, in the
 * Inite-Actor header) and auth decides here, once for every product, whether
 * that person may make the change:
 *
 *   a. The actor is an active member of the org whose role grants the
 *      permission the write needs (org:members:manage for members and
 *      invites, org:roles:manage for custom roles). Else forbidden_actor.
 *   b. Nobody changes or removes themselves (self_change): an owner hands the
 *      org over with POST /:slug/transfer instead.
 *   c. A role that manages the org (it grants org:members:manage or
 *      org:roles:manage, as owner and admin do) is given, changed or taken
 *      away only by an owner (owner_only).
 *   d. Nobody gives a role, or defines one, with an org: permission they do
 *      not hold themselves (forbidden_actor).
 *
 * A write without an actor is the product acting by itself (its seeds, the
 * owner it sets when a tenant opens, an operator's script): the rules above do
 * not apply to it, and the audit says no person did it. Every write with an
 * actor carries the actor's DID in the audit.
 */
import { AppOrgRefusal, OWNER_ROLE } from './app-orgs';
import { hasPermission } from '../rbac/permissions';

export const MEMBERS_MANAGE = 'org:members:manage';
export const ROLES_MANAGE = 'org:roles:manage';

/** A role with its permission set, as auth resolved it for one org. */
export interface RoleGrant {
  role: string;
  permissions: string[];
}
/** The person acting, as auth found them in the org. */
export interface Actor extends RoleGrant {
  did: string;
}

export const forbidden = (description: string) =>
  new AppOrgRefusal(403, 'forbidden_actor', description);

const grants = (g: RoleGrant, permission: string) =>
  hasPermission(new Set(g.permissions), permission);

/** Rule c: the role manages the org's people or roles. */
export function manages(g: RoleGrant): boolean {
  return grants(g, MEMBERS_MANAGE) || grants(g, ROLES_MANAGE);
}

/** Rule a. */
export function assertMay(actor: Actor, permission: string): void {
  if (!grants(actor, permission)) {
    throw forbidden(`This person's role does not grant ${permission}`);
  }
}

/** Rule d: every org: permission in `permissions` is one the actor holds. */
export function assertWithin(actor: Actor, permissions: string[]): void {
  const beyond = permissions.filter((p) => p.startsWith('org:') && !grants(actor, p));
  if (beyond.length > 0) {
    throw forbidden(`This person cannot grant ${beyond.join(', ')}`);
  }
}

/** Rules c and d for one role the actor gives, takes away or invites to. */
export function assertMayHandle(actor: Actor, g: RoleGrant): void {
  if (manages(g) && actor.role !== OWNER_ROLE) {
    throw new AppOrgRefusal(
      403,
      'owner_only',
      'Only an owner gives, changes or takes away a role that manages the organization',
    );
  }
  assertWithin(actor, g.permissions);
}

/**
 * Rules a-d for a change to a member: `current` is their role now (null when
 * they are not a member yet), `next` the role they get (null when removed).
 */
export function assertMayChange(
  actor: Actor,
  target: { did: string; current: RoleGrant | null; next: RoleGrant | null },
): void {
  assertMay(actor, MEMBERS_MANAGE);
  if (target.did === actor.did) {
    throw new AppOrgRefusal(
      403,
      'self_change',
      'Nobody changes their own role or removes themselves; an owner transfers the organization',
    );
  }
  if (target.current) assertMayHandle(actor, target.current);
  if (target.next) assertMayHandle(actor, target.next);
}
