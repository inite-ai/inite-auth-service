import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SettingsService } from '../common/settings/settings.service';
import { PrismaService } from '../prisma/prisma.service';
import { revokeMemberKeysIn } from '../organizations/membership-end';
import type { SecurityEventActor, SecurityEventRecord } from '../security-events/catalogue';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import {
  APP_ORGS_SCOPE,
  type AppOrgsCaller,
  AppOrgRefusal,
  OWNER_ROLE,
  isSystemRole,
  notFound,
  ownedBy,
} from './app-orgs';
import { type Actor, type RoleGrant, forbidden } from './app-orgs-actor';
import { SYSTEM_ROLE_PERMISSIONS } from '../rbac/permissions';

export const ORG_SELECT = {
  id: true,
  companyId: true,
  slug: true,
  name: true,
  metadata: true,
} as const;
export type OrgRow = {
  id: string;
  companyId: string;
  slug: string;
  name: string;
  metadata: unknown;
};
type Db = Prisma.TransactionClient | PrismaService;

/** The runtime setting behind rule 11 (common/settings/organisation-settings.ts). */
export const APP_ORG_MEMBER_NEEDS_ACCEPTANCE = 'APP_ORG_MEMBER_NEEDS_ACCEPTANCE';

/**
 * What the app-orgs services share (rules in app-orgs.ts): the caller's own
 * org by slug, a person by DID, the role check, the membership writes that
 * keep the last owner (rule 7), and the audit of every write (rule 9).
 */
@Injectable()
export class AppOrgsCore {
  constructor(
    readonly prisma: PrismaService,
    @Optional() private readonly audit?: OAuthAuditService,
    @Optional() private readonly settings?: SettingsService,
  ) {}

  /** Rule 4: the caller's org with this slug, else 404 (whoever else holds it). */
  async ownedOrg(caller: AppOrgsCaller, slug: string, db: Db = this.prisma): Promise<OrgRow> {
    const org = await db.organization.findUnique({ where: { slug }, select: ORG_SELECT });
    if (!org || !ownedBy(org, caller.clientId)) throw notFound();
    return org;
  }

  /** Rule 5: the person with this DID. */
  async userByDid(sub: string, db: Db = this.prisma) {
    const user = await db.user.findUnique({
      where: { did: sub },
      select: { id: true, did: true, email: true, emailVerified: true },
    });
    if (!user) throw new AppOrgRefusal(404, 'unknown_user', 'No person has this DID');
    return user;
  }

  /** Rule 6: a system role, or a custom role of this org. */
  async assertRole(orgId: string, role: string, db: Db = this.prisma): Promise<void> {
    if (isSystemRole(role)) return;
    const custom = await db.orgRole.findUnique({
      where: { organizationId_slug: { organizationId: orgId, slug: role } },
      select: { id: true },
    });
    if (!custom) {
      throw new AppOrgRefusal(400, 'invalid_role', "Neither a system role nor one of the org's");
    }
  }

  /** A role of this org with its permissions: a system role, else the org's own (none: no permissions). */
  async grantOf(orgId: string, role: string, db: Db = this.prisma): Promise<RoleGrant> {
    if (isSystemRole(role)) return { role, permissions: SYSTEM_ROLE_PERMISSIONS[role] ?? [] };
    const custom = await db.orgRole.findUnique({
      where: { organizationId_slug: { organizationId: orgId, slug: role } },
      select: { permissions: true },
    });
    return { role, permissions: custom?.permissions ?? [] };
  }

  /** The person's active role in the org, or null when they are not an active member. */
  async roleIn(orgId: string, userId: string, db: Db = this.prisma): Promise<RoleGrant | null> {
    const row = await db.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId: orgId } },
      select: { role: true, status: true },
    });
    return row && row.status === 'active' ? this.grantOf(orgId, row.role, db) : null;
  }

  /** Rule 10a: the acting person, an active member of the org, else forbidden_actor. */
  async actorIn(orgId: string, did: string, db: Db = this.prisma): Promise<Actor> {
    const user = await db.user.findUnique({ where: { did }, select: { id: true } });
    const grant = user ? await this.roleIn(orgId, user.id, db) : null;
    if (!grant) throw forbidden('The acting person is not an active member of this organization');
    return { did, ...grant };
  }

  /**
   * A membership write in one transaction that holds the org row, so two
   * writers cannot each see "another owner is left" and both leave (rule 7).
   */
  inOrgLock<T>(orgId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "organizations" WHERE "id" = ${orgId}::uuid FOR UPDATE`;
      return fn(tx);
    });
  }

  /**
   * Upsert the person's membership with this role; never the last owner
   * demoted. Active, unless the write is a direct add (rule 11): then a
   * person who is not an active member yet is `pending` until they accept.
   */
  async writeMembership(
    tx: Prisma.TransactionClient,
    m: { orgId: string; userId: string; role: string; direct?: boolean },
  ) {
    const where = { userId_organizationId: { userId: m.userId, organizationId: m.orgId } };
    const existing = await tx.membership.findUnique({
      where,
      select: { role: true, status: true },
    });
    if (existing && m.role !== OWNER_ROLE) await this.keepAnOwner(tx, m, existing);
    const status = m.direct ? await this.directStatus(tx, m.orgId, existing) : 'active';
    return tx.membership.upsert({
      where,
      create: { userId: m.userId, organizationId: m.orgId, role: m.role, status },
      update: { role: m.role, status },
      select: { role: true, status: true },
    });
  }

  /**
   * Rule 11, while APP_ORG_MEMBER_NEEDS_ACCEPTANCE is on (off: a direct add
   * is active at once): a direct add leaves an active member active, seats the first
   * member of an org nobody is in yet (the product seating its creator), and
   * otherwise waits for the person.
   */
  private async directStatus(
    tx: Prisma.TransactionClient,
    orgId: string,
    existing: { status: string } | null,
  ): Promise<'active' | 'pending'> {
    if (!this.settings?.flag(APP_ORG_MEMBER_NEEDS_ACCEPTANCE)) return 'active';
    if (existing?.status === 'active') return 'active';
    const seated = await tx.membership.count({ where: { organizationId: orgId, status: 'active' } });
    return seated === 0 ? 'active' : 'pending';
  }

  /** Rule 11: the person takes up a pending membership. An active one stays as it is. */
  async acceptMembership(tx: Prisma.TransactionClient, orgId: string, userId: string) {
    const where = { userId_organizationId: { userId, organizationId: orgId } };
    const existing = await tx.membership.findUnique({
      where,
      select: { role: true, status: true },
    });
    if (!existing || (existing.status !== 'pending' && existing.status !== 'active')) {
      throw new AppOrgRefusal(404, 'not_member', 'No membership waits for this person');
    }
    if (existing.status === 'active') return existing;
    return tx.membership.update({
      where,
      data: { status: 'active' },
      select: { role: true, status: true },
    });
  }

  /**
   * Remove the person's membership, if any; never the last owner. The keys
   * issued for the person in the org are revoked with it; the answer is
   * their events, to announce after the commit.
   */
  async removeMembership(
    tx: Prisma.TransactionClient,
    m: { orgId: string; userId: string; by: SecurityEventActor },
  ): Promise<SecurityEventRecord[]> {
    const { orgId, userId } = m;
    const where = { userId_organizationId: { userId, organizationId: orgId } };
    const existing = await tx.membership.findUnique({
      where,
      select: { role: true, status: true },
    });
    if (!existing) return [];
    await this.keepAnOwner(tx, { orgId, userId }, existing);
    await tx.membership.delete({ where });
    return revokeMemberKeysIn(tx, {
      userId,
      organizationId: orgId,
      cause: 'member_removed',
      actor: m.by,
    });
  }

  /** Rule 7: leaving `existing` behind must leave another active owner. */
  private async keepAnOwner(
    tx: Prisma.TransactionClient,
    m: { orgId: string; userId: string },
    existing: { role: string; status: string },
  ): Promise<void> {
    if (existing.role !== OWNER_ROLE || existing.status !== 'active') return;
    const others = await tx.membership.count({
      where: {
        organizationId: m.orgId,
        role: OWNER_ROLE,
        status: 'active',
        userId: { not: m.userId },
      },
    });
    if (others === 0) {
      throw new AppOrgRefusal(409, 'last_owner', 'The last owner of an organization stays');
    }
  }

  /**
   * Rule 9: run a write and audit it, success or refusal. `metadata` holds
   * slugs, DIDs, roles and ids only: never an email or a token.
   */
  async audited<T>(
    caller: AppOrgsCaller,
    a: { event: string; sub?: string | null; metadata: Record<string, unknown> },
    fn: () => Promise<T>,
  ): Promise<T> {
    // Rule 10: the person on whose behalf the product wrote, or null for the product itself.
    a.metadata.actor = caller.actor ?? null;
    try {
      const out = await fn();
      await this.record(caller, a);
      return out;
    } catch (err) {
      const refusal =
        err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
          ? new AppOrgRefusal(409, 'conflict', 'Another write got there first; try again')
          : err;
      if (refusal instanceof AppOrgRefusal) await this.record(caller, a, refusal.code);
      throw refusal;
    }
  }

  private record(
    caller: AppOrgsCaller,
    a: { event: string; sub?: string | null; metadata: Record<string, unknown> },
    refused?: string,
  ): Promise<void> {
    return (
      this.audit?.record({
        event: `app_orgs.${a.event}`,
        clientId: caller.clientId,
        sub: a.sub ?? null,
        scopes: [APP_ORGS_SCOPE],
        success: !refused,
        errorMessage: refused ?? null,
        metadata: a.metadata,
      }) ?? Promise.resolve()
    );
  }
}
