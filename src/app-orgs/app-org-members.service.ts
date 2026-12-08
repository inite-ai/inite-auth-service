import { Injectable } from '@nestjs/common';
import { AppOrgsCore, ORG_SELECT } from './app-orgs-core.service';
import { type AppOrgsCaller, ownedBy, ownedWhere, orgViewOf } from './app-orgs';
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

  /** PUT /:slug/members/:sub: add the person, or change their role. */
  put(caller: AppOrgsCaller, slug: string, m: { sub: string; role: string }): Promise<MemberView> {
    const metadata = { slug, role: m.role };
    return this.core.audited(caller, { event: 'member_upsert', sub: m.sub, metadata }, async () => {
      const org = await this.core.ownedOrg(caller, slug);
      const user = await this.core.userByDid(m.sub);
      await this.core.assertRole(org.id, m.role);
      const row = await this.core.inOrgLock(org.id, (tx) =>
        this.core.writeMembership(tx, { orgId: org.id, userId: user.id, role: m.role }),
      );
      return { sub: m.sub, role: row.role, status: row.status };
    });
  }

  /** DELETE /:slug/members/:sub. Not a member: nothing to do. */
  async remove(caller: AppOrgsCaller, slug: string, sub: string): Promise<void> {
    await this.core.audited(
      caller,
      { event: 'member_remove', sub, metadata: { slug } },
      async () => {
        const org = await this.core.ownedOrg(caller, slug);
        const user = await this.core.userByDid(sub);
        await this.core.inOrgLock(org.id, (tx) => this.core.removeMembership(tx, org.id, user.id));
      },
    );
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
    const metadata = { slug, role: r.role, permissions: r.permissions };
    return this.core.audited(caller, { event: 'role_upsert', metadata }, async () => {
      const org = await this.core.ownedOrg(caller, slug);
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
