/**
 * The bodies and path parameters of /v1/app-orgs, checked (rules in
 * app-orgs.ts). Anything else in a body is ignored. Each parser throws an
 * AppOrgRefusal 400 before the service is called.
 */
import { AppOrgRefusal, isSystemRole } from './app-orgs';
import { isReservedRoleName } from '../rbac/reserved-roles';

const TENANT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const NAME_MAX = 200;
const ROLE = /^[a-z][a-z0-9_-]{0,63}$/;
/** An app permission ("course:approve", "org:*"); never the bare "*" super-grant. */
const PERMISSION = /^[a-z][a-z0-9_-]*(?::(?:[a-z0-9_-]+|\*))*$/;
const PERMISSIONS_MAX = 64;
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const EMAIL_MAX = 254;
const INVITED_BY_MAX = 200;
const TOKEN = /^[A-Za-z0-9_-]{20,200}$/;
const SUB_MAX = 512;
export const INVITE_TTL_DAYS = { default: 14, max: 30 } as const;

export interface OrgInput {
  name: string;
  tenantId: string;
  active: boolean;
}
export interface RoleInput {
  name: string;
  permissions: string[];
}
export interface InviteInput {
  email: string;
  role: string;
  invitedBy: string | null;
  ttlDays: number;
}
export interface AcceptInput {
  token: string;
  sub: string;
}

const bad = (description: string) => new AppOrgRefusal(400, 'invalid_request', description);

function objectOf(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function nameOf(v: unknown): string {
  const name = typeof v === 'string' ? v.trim() : '';
  if (!name || name.length > NAME_MAX) throw bad(`name is 1-${NAME_MAX} characters`);
  return name;
}

export function parseOrgInput(body: unknown): OrgInput {
  const b = objectOf(body);
  const name = nameOf(b.name);
  if (typeof b.tenantId !== 'string' || !TENANT_ID.test(b.tenantId)) {
    throw bad('tenantId is 1-128 letters, digits, "_" or "-"');
  }
  if (b.active !== undefined && typeof b.active !== 'boolean') throw bad('active is a boolean');
  return { name, tenantId: b.tenantId, active: b.active !== false };
}

/** A role slug: a path parameter or a body field. */
export function parseRole(v: unknown): string {
  if (typeof v !== 'string' || !ROLE.test(v)) {
    throw new AppOrgRefusal(
      400,
      'invalid_role',
      'A role is lower-case letters, digits, "_" or "-"',
    );
  }
  return v;
}

/** The body of PUT /:slug/members/:sub. */
export function parseMemberInput(body: unknown): { role: string } {
  return { role: parseRole(objectOf(body).role) };
}

/**
 * PUT /:slug/roles/:role: a custom role. A system role's slug is refused
 * (rule 6), and so is a name that means something outside the organisation
 * (rbac/reserved-roles.ts).
 */
export function parseRoleInput(slug: string, body: unknown): RoleInput {
  if (isSystemRole(parseRole(slug))) {
    throw new AppOrgRefusal(400, 'reserved_role', `"${slug}" is a system role`);
  }
  if (isReservedRoleName(slug)) {
    throw new AppOrgRefusal(400, 'reserved_role', `"${slug}" is a reserved role name`);
  }
  const b = objectOf(body);
  const name = nameOf(b.name);
  const p = b.permissions;
  if (!Array.isArray(p) || p.length > PERMISSIONS_MAX) {
    throw bad(`permissions is a list of at most ${PERMISSIONS_MAX}`);
  }
  for (const x of p) {
    if (typeof x !== 'string' || x.length > 128 || !PERMISSION.test(x)) {
      throw bad('a permission is "<area>" or "<area>:<action>", lower-case; never "*" alone');
    }
  }
  return { name, permissions: [...new Set(p as string[])] };
}

function ttlOf(v: unknown): number {
  if (v === undefined || v === null) return INVITE_TTL_DAYS.default;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > INVITE_TTL_DAYS.max) {
    throw bad(`ttlDays is a whole number of days, 1-${INVITE_TTL_DAYS.max}`);
  }
  return v;
}

export function parseInviteInput(body: unknown): InviteInput {
  const b = objectOf(body);
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (email.length > EMAIL_MAX || !EMAIL.test(email)) throw bad('email is an email address');
  const role = parseRole(b.role);
  let invitedBy: string | null = null;
  if (b.invitedBy !== undefined && b.invitedBy !== null) {
    if (
      typeof b.invitedBy !== 'string' ||
      !b.invitedBy.trim() ||
      b.invitedBy.length > INVITED_BY_MAX
    ) {
      throw bad(`invitedBy is 1-${INVITED_BY_MAX} characters`);
    }
    invitedBy = b.invitedBy.trim();
  }
  return { email, role, invitedBy, ttlDays: ttlOf(b.ttlDays) };
}

/** A person's DID, from a path or a body (rule 5). */
export function parseSub(v: unknown): string {
  if (typeof v !== 'string' || !v || v.length > SUB_MAX || /\s/.test(v)) {
    throw bad("sub is the person's DID");
  }
  return v;
}

export function parseAcceptInput(body: unknown): AcceptInput {
  const b = objectOf(body);
  if (typeof b.token !== 'string' || !TOKEN.test(b.token)) {
    // Shaped like no token auth ever issued: the same answer as an unknown one.
    throw new AppOrgRefusal(404, 'invite_not_found', 'No such invite');
  }
  return { token: b.token, sub: parseSub(b.sub) };
}

/** The Inite-Actor header (rule 10): the DID of the person the product writes for, or null. */
export const ACTOR_HEADER = 'inite-actor';
export function parseActor(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (Array.isArray(v)) throw bad('one Inite-Actor header at most');
  return parseSub(v);
}

/** The body of POST /:slug/transfer: the new owner's DID. */
export function parseTransferInput(body: unknown): string {
  return parseSub(objectOf(body).to);
}
