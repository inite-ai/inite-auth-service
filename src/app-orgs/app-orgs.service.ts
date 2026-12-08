import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppOrgsCore, ORG_SELECT } from './app-orgs-core.service';
import {
  type AppOrgView,
  type AppOrgsCaller,
  AppOrgRefusal,
  appMetadata,
  assertSlug,
  companyIdFor,
  orgViewOf,
  ownedBy,
  ownedWhere,
} from './app-orgs';
import type { OrgInput } from './app-orgs.input';

const taken = (description: string) => new AppOrgRefusal(409, 'slug_taken', description);

/** The org rows of app orgs (rules 2-4 of app-orgs.ts). Never memberships, roles or keys. */
@Injectable()
export class AppOrgsService {
  constructor(private readonly core: AppOrgsCore) {}

  /** PUT /:slug: create the tenant's org, or bring it to this slug, name and state. Idempotent. */
  upsert(caller: AppOrgsCaller, slug: string, input: OrgInput): Promise<AppOrgView> {
    const metadata = { slug, tenantId: input.tenantId, active: input.active };
    return this.core.audited(caller, { event: 'org_upsert', metadata }, async () => {
      assertSlug(slug, caller);
      try {
        return await this.write(caller, slug, input);
      } catch (err) {
        // Two writers raced on the unique slug or companyId: the slug is someone's now.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
          throw taken('Another organization has this slug');
        throw err;
      }
    });
  }

  private write(caller: AppOrgsCaller, slug: string, input: OrgInput): Promise<AppOrgView> {
    const companyId = companyIdFor(caller.clientId, input.tenantId);
    return this.core.prisma.$transaction(async (tx) => {
      const bySlug = await tx.organization.findUnique({ where: { slug }, select: ORG_SELECT });
      if (bySlug && (!ownedBy(bySlug, caller.clientId) || bySlug.companyId !== companyId)) {
        throw taken('Another organization has this slug');
      }
      const byTenant =
        bySlug ?? (await tx.organization.findUnique({ where: { companyId }, select: ORG_SELECT }));
      if (byTenant && !ownedBy(byTenant, caller.clientId)) {
        throw taken('Another organization holds this tenant');
      }
      const data = {
        slug,
        name: input.name,
        metadata: appMetadata(byTenant?.metadata, caller, input) as Prisma.InputJsonValue,
      };
      const row = byTenant
        ? await tx.organization.update({ where: { id: byTenant.id }, data, select: ORG_SELECT })
        : await tx.organization.create({ data: { ...data, companyId }, select: ORG_SELECT });
      return orgViewOf(row);
    });
  }

  /** GET /: the caller's own orgs. */
  async list(caller: AppOrgsCaller): Promise<AppOrgView[]> {
    const rows = await this.core.prisma.organization.findMany({
      where: ownedWhere(caller.clientId),
      select: ORG_SELECT,
      orderBy: { slug: 'asc' },
    });
    return rows.filter((r) => ownedBy(r, caller.clientId)).map(orgViewOf);
  }

  /** GET /:slug: one of them. */
  async get(caller: AppOrgsCaller, slug: string): Promise<AppOrgView> {
    return orgViewOf(await this.core.ownedOrg(caller, slug));
  }
}
