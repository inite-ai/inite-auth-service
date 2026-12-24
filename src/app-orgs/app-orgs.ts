/**
 * App orgs (issue #350): a product whose tenants are teams (a training
 * centre with its admins, trainers and learners) keeps that team in INITE ID
 * rather than in a members table of its own. The storefront-orgs pattern
 * (#304, src/customer-lane/storefront-orgs.ts) extended to members, custom
 * roles and invites.
 *
 * The rules, all here so they read as one:
 *
 *   1. Only a machine token (client_credentials) with scope orgs:manage, from
 *      a client that is active and has an orgsPrefix (clients/<id>.json),
 *      looked up fresh per call. Nothing else may call.
 *   2. The slug is an org slug and starts with the caller's prefix, so two
 *      products never collide on the family-wide unique slug.
 *   3. companyId = "<clientId>:<tenantId>": one org per tenant, never a real
 *      company id.
 *   4. An org is the caller's when metadata.app.owner is its client id and its
 *      companyId is under the caller's namespace. Any other org, and its
 *      members, roles and invites, is 404 to it; a slug held by another org
 *      is 409 slug_taken on PUT.
 *   5. A member is addressed by the person's DID (User.did), never by auth's
 *      user UUID. A DID no person has is unknown_user.
 *   6. A role is a system role (src/rbac/permissions.ts) or one of the org's
 *      own custom roles; a custom role never takes a system role's slug.
 *   7. The last active owner of an org can be neither removed nor demoted
 *      (last_owner), whether by a PUT, a DELETE or an accepted invite.
 *   8. An invite's token is shown once and stored as its SHA-256. It is
 *      accepted once, before it expires, unless revoked, by the person whose
 *      verified email equals the invite's (case-insensitive). The product
 *      mails it itself: auth never sends mail here.
 *   9. Every write is audited (app_orgs.*), refusals too; no email and no
 *      token ever goes into the audit or the logs.
 *  10. Who may change whom is decided here, for every product: a write made
 *      on a person's behalf names them in the Inite-Actor header, and
 *      app-orgs-actor.ts says whether that person may make it (their role's
 *      permission, nobody changes themselves, only an owner touches a role
 *      that manages the org, nobody grants beyond what they hold). The owner
 *      hands the org over with POST /:slug/transfer, actor required.
 *  11. Nobody is put into an org without agreeing. An invite is accepted by
 *      the person (rule 8). While the runtime setting
 *      APP_ORG_MEMBER_NEEDS_ACCEPTANCE is on (off by default: a direct add
 *      is active at once), a direct add (PUT /:slug/members/:sub) of a
 *      person who is not an active member yet writes the membership as
 *      `pending`; it becomes active when the person accepts (POST
 *      /:slug/members/:sub/accept, Inite-Actor naming that same person) or
 *      accepts an invite to the org. A pending membership gives no right in
 *      the org and is never in a token. The one direct add that is active at
 *      once is the first member of an org nobody is in yet.
 */
import { createHash, randomBytes } from 'node:crypto';
import { isSlug } from '../oauth/customer-lane';
import { SYSTEM_ROLE_PERMISSIONS } from '../rbac/permissions';

export const APP_ORGS_SCOPE = 'orgs:manage';
export const OWNER_ROLE = 'owner';

/**
 * The caller, as the guard established it, and the person it writes for
 * (rule 10: the Inite-Actor header's DID; null or absent when the product
 * acts by itself).
 */
export interface AppOrgsCaller {
  clientId: string;
  prefix: string;
  actor?: string | null;
}

/** One org, as the product sees it. */
export interface AppOrgView {
  id: string;
  slug: string;
  name: string;
  tenantId: string;
  active: boolean;
}

/** A refusal: HTTP status, stable code, plain description. */
export class AppOrgRefusal extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409 | 410,
    public readonly code: string,
    description: string,
  ) {
    super(description);
    this.name = 'AppOrgRefusal';
  }
}

export const notFound = () =>
  new AppOrgRefusal(404, 'org_not_found', 'No organization of this client has this slug');

/** Rule 3. */
export function companyIdFor(clientId: string, tenantId: string): string {
  return `${clientId}:${tenantId}`;
}

/** Rule 2: a well-formed slug under the caller's prefix, with something after it. */
export function assertSlug(slug: string, caller: AppOrgsCaller): void {
  if (!isSlug(slug)) throw new AppOrgRefusal(400, 'invalid_slug', 'Not an organization slug');
  if (!slug.startsWith(caller.prefix) || slug.length === caller.prefix.length) {
    throw new AppOrgRefusal(
      400,
      'invalid_slug',
      `This client's organization slugs start with "${caller.prefix}"`,
    );
  }
}

export function metadataOf(m: unknown): Record<string, unknown> {
  return m && typeof m === 'object' && !Array.isArray(m)
    ? { ...(m as Record<string, unknown>) }
    : {};
}

function appOf(m: unknown): { owner?: unknown; tenantId?: unknown } {
  const app = metadataOf(m).app;
  return app && typeof app === 'object' ? (app as { owner?: unknown; tenantId?: unknown }) : {};
}

/** Rule 4: the org belongs to this caller. */
export function ownedBy(org: { companyId: string; metadata: unknown }, clientId: string): boolean {
  return appOf(org.metadata).owner === clientId && org.companyId.startsWith(`${clientId}:`);
}

/** The Prisma filter for rule 4 (ownedBy still checks each row). */
export function ownedWhere(clientId: string) {
  return {
    companyId: { startsWith: `${clientId}:` },
    metadata: { path: ['app', 'owner'], equals: clientId },
  };
}

/** The metadata to write: metadata.app and status, every other key kept. */
export function appMetadata(
  existing: unknown,
  caller: AppOrgsCaller,
  input: { tenantId: string; active: boolean },
): Record<string, unknown> {
  return {
    ...metadataOf(existing),
    app: { owner: caller.clientId, tenantId: input.tenantId },
    status: input.active ? 'active' : 'inactive',
  };
}

/** An org row as the product sees it. */
export function orgViewOf(org: {
  id: string;
  slug: string;
  name: string;
  metadata: unknown;
}): AppOrgView {
  const tenantId = appOf(org.metadata).tenantId;
  return {
    id: org.id,
    slug: org.slug,
    name: org.name,
    tenantId: typeof tenantId === 'string' ? tenantId : '',
    active: metadataOf(org.metadata).status !== 'inactive',
  };
}

/** Rule 6: a built-in role (an own key of the catalog, never a prototype name). */
export function isSystemRole(slug: string): boolean {
  return Object.prototype.hasOwnProperty.call(SYSTEM_ROLE_PERMISSIONS, slug);
}

/** Rule 8: a fresh invite token (256 bits) and the hash that is all auth keeps. */
export function newInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashInviteToken(token) };
}

export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
