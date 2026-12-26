import { announceSecurityEvents } from '../security-events/must-write';
import { Injectable } from '@nestjs/common';
import { AppOrgsCore, ORG_SELECT } from './app-orgs-core.service';
import {
  type AppOrgsCaller,
  AppOrgRefusal,
  OWNER_ROLE,
  ownedBy,
  ownedWhere,
  orgViewOf,
} from './app-orgs';
import {
  ROLES_MANAGE,
  assertMay,
  assertMayChange,
  assertWithin,
  forbidden,
} from './app-orgs-actor';
import type { RoleInput } from './app-orgs.input';
import { SYSTEM_ROLE_PERMISSIONS } from '../rbac/permissions';

export interface MemberView {
  sub: string;
  role: string;
  status: string;
}
export interface MembershipView {
  id: string;
  slug: string;
  tenantId: string;
  role: string;
}
export interface RoleView {
  slug: string;
  name: string;
  permissions: string[];
  system: boolean;
}

const customRole = (r: { slug: string; name: string; permissions: string[] }): RoleView => ({
  slug: r.slug,
  name: r.name,
  permissions: r.permissions,
  system: false,
});

/** Members and custom roles of app orgs (rules 5-7 of app-orgs.ts). */
@Injectable()
export class AppOrgMembersService {
  constructor(private readonly core: AppOrgsCore) {}

  /** GET /:slug/members. */
  async list(caller: AppOrgsCaller, slug: string): Promise<MemberView[]> {
    const org = await this.core.ownedOrg(caller, slug);
    const rows = await this.core.prisma.membership.findMany({
      where: { organizationId: org.id },
      select: { role: true, status: true, user: { select: { did: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({ sub: r.user.did, role: r.role, status: r.status }));
  }

  /**
   * PUT /:slug/members/:sub: add the person, or change their role. With an
   * actor, rule 10 decides inside the org lock, so two people acting at once
   * each see the other's change. A person who is not an active member yet is
   * added as `pending` (rule 11): the answer's `status` says which.
   */
  put(caller: AppOrgsCaller, slug: string, m: { sub: string; role: string }): Promise<MemberView> {
    const actor = caller.actor ?? null;
    const metadata = { slug, role: m.role };
    return this.core.audited(caller, { event: 'member_upsert', sub: m.sub, metadata }, async () => {
      const org = await this.core.ownedOrg(caller, slug);
      const user = await this.core.userByDid(m.sub);
      await this.core.assertRole(org.id, m.role);
      const row = await this.core.inOrgLock(org.id, async (tx) => {
        if (actor) {
          assertMayChange(await this.core.actorIn(org.id, actor, tx), {
            did: m.sub,
            current: await this.core.roleIn(org.id, user.id, tx),
            next: await this.core.grantOf(org.id, m.role, tx),
          });
        }
        return this.core.writeMembership(tx, {
          orgId: org.id,
          userId: user.id,
          role: m.role,
          direct: true,
        });
      });
      return { sub: m.sub, role: row.role, status: row.status };
    });
  }

  /**
   * POST /:slug/members/:sub/accept: the person takes up a membership they
   * were added to (rule 11). The product says who is asking in Inite-Actor,
   * and it has to be the person themself.
   */
  accept(caller: AppOrgsCaller, slug: string, sub: string): Promise<MemberView> {
    const metadata = { slug };
    return this.core.audited(caller, { event: 'member_accept', sub, metadata }, async () => {
      if (caller.actor !== sub) {
        throw forbidden('Only the person themself accepts a membership (Inite-Actor)');
      }
      const org = await this.core.ownedOrg(caller, slug);
      const user = await this.core.userByDid(sub);
      const row = await this.core.inOrgLock(org.id, (tx) =>
        this.core.acceptMembership(tx, org.id, user.id),
      );
      return { sub, role: row.role, status: row.status };
    });
  }

  /** DELETE /:slug/members/:sub. Not a member: nothing to do. With an actor, rule 10 decides. */
  async remove(caller: AppOrgsCaller, slug: string, sub: string): Promise<void> {
    const actor = caller.actor ?? null;
    await this.core.audited(
      caller,
      { event: 'member_remove', sub, metadata: { slug } },
      async () => {
        const org = await this.core.ownedOrg(caller, slug);
        const user = await this.core.userByDid(sub);
        const revoked = await this.core.inOrgLock(org.id, async (tx) => {
          if (actor) {
            assertMayChange(await this.core.actorIn(org.id, actor, tx), {
              did: sub,
              current: await this.core.roleIn(org.id, user.id, tx),
              next: null,
            });
          }
          // The person the product acts for, or the product itself.
          const by = actor
            ? { kind: 'person' as const, userId: actor, clientId: caller.clientId }
            : { kind: 'machine' as const, clientId: caller.clientId };
          return this.core.removeMembership(tx, { orgId: org.id, userId: user.id, by });
        });
        announceSecurityEvents(revoked);
      },
    );
  }

  /**
   * POST /:slug/transfer: the acting owner hands the org to another active
   * member, who becomes an owner, and stays on as an admin. One transaction:
   * there is an owner at every moment, and no second write can slip between.
   */
  transfer(caller: AppOrgsCaller, slug: string, to: string): Promise<MemberView[]> {
    const from = caller.actor;
    const metadata = { slug };
    return this.core.audited(caller, { event: 'owner_transfer', sub: to, metadata }, async () => {
      if (!from)
        throw new AppOrgRefusal(
          400,
          'invalid_request',
          'A transfer names the acting owner (Inite-Actor)',
        );
      const org = await this.core.ownedOrg(caller, slug);
      const next = await this.core.userByDid(to);
      return this.core.inOrgLock(org.id, async (tx) => {
        const actor = await this.core.actorIn(org.id, from, tx);
        if (actor.role !== OWNER_ROLE) {
          throw new AppOrgRefusal(403, 'owner_only', 'Only an owner hands the organization over');
        }
        if (to === from) {
          throw new AppOrgRefusal(403, 'self_change', "The organization is already this person's");
        }
        if (!(await this.core.roleIn(org.id, next.id, tx))) {
          throw new AppOrgRefusal(404, 'not_member', 'The new owner is not an active member yet');
        }
        const me = await this.core.userByDid(from, tx);
        const owner = await this.core.writeMembership(tx, {
          orgId: org.id,
          userId: next.id,
          role: OWNER_ROLE,
        });
        const admin = await this.core.writeMembership(tx, {
          orgId: org.id,
          userId: me.id,
          role: 'admin',
        });
        return [
          { sub: to, role: owner.role, status: owner.status },
          { sub: from, role: admin.role, status: admin.status },
        ];
      });
    });
  }

  /** GET /members/:sub: the caller's orgs this person is an active member of. */
  async of(caller: AppOrgsCaller, sub: string): Promise<MembershipView[]> {
    const user = await this.core.userByDid(sub);
    const rows = await this.core.prisma.membership.findMany({
      where: { userId: user.id, status: 'active', organization: ownedWhere(caller.clientId) },
      select: { role: true, organization: { select: ORG_SELECT } },
    });
    return rows
      .filter((r) => ownedBy(r.organization, caller.clientId))
      .map((r) => {
        const o = orgViewOf(r.organization);
        return { id: o.id, slug: o.slug, tenantId: o.tenantId, role: r.role };
      })
      .sort((a, b) => a.slug.localeCompare(b.slug));
  }

  /** GET /:slug/roles: the system roles, then the org's own. */
  async roles(caller: AppOrgsCaller, slug: string): Promise<RoleView[]> {
    const org = await this.core.ownedOrg(caller, slug);
    const custom = await this.core.prisma.orgRole.findMany({
      where: { organizationId: org.id },
      select: { slug: true, name: true, permissions: true },
      orderBy: { slug: 'asc' },
    });
    const system = Object.entries(SYSTEM_ROLE_PERMISSIONS).map(([s, permissions]) => ({
      slug: s,
      name: s,
      permissions,
      system: true,
    }));
    return [...system, ...custom.map(customRole)];
  }

  /** PUT /:slug/roles/:role: create or change one of the org's custom roles. */
  putRole(caller: AppOrgsCaller, slug: string, r: { role: string } & RoleInput): Promise<RoleView> {
    const actor = caller.actor ?? null;
    const metadata = { slug, role: r.role, permissions: r.permissions };
    return this.core.audited(caller, { event: 'role_upsert', metadata }, async () => {
      const org = await this.core.ownedOrg(caller, slug);
      if (actor) {
        // Rule 10a and d: a person defines a role only within what they hold themselves.
        const who = await this.core.actorIn(org.id, actor);
        assertMay(who, ROLES_MANAGE);
        assertWithin(who, r.permissions);
      }
      const data = { name: r.name, permissions: r.permissions };
      const row = await this.core.prisma.orgRole.upsert({
        where: { organizationId_slug: { organizationId: org.id, slug: r.role } },
        create: { organizationId: org.id, slug: r.role, ...data },
        update: data,
        select: { slug: true, name: true, permissions: true },
      });
      return customRole(row);
    });
  }
}
