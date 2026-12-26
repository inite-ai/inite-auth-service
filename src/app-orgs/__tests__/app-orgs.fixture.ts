import { apiKeyTable, type KeyRow } from '../../organizations/membership-end.test-fixture';
import type { SecurityEventRecord } from '../../security-events/catalogue';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { OAuthAuditService } from '../../audit/oauth-audit.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { AppOrgsCore } from '../app-orgs-core.service';
import { AppOrgsService } from '../app-orgs.service';
import { AppOrgMembersService } from '../app-org-members.service';
import { AppOrgInvitesService } from '../app-org-invites.service';
import type { AppOrgsCaller } from '../app-orgs';

/**
 * One in-memory store behind the real app-orgs services: organizations,
 * users, memberships, org roles and invites, with the unique slug, companyId
 * and tokenHash enforced the way Postgres does, and the API keys issued for
 * its people.
 */

export type Org = { id: string; companyId: string; slug: string; name: string; metadata: unknown };
export type User = { id: string; did: string; email: string | null; emailVerified: boolean };
type Member = { userId: string; organizationId: string; role: string; status: string };
type Role = { organizationId: string; slug: string; name: string; permissions: string[] };
export type Invite = {
  id: string;
  organizationId: string;
  email: string;
  role: string;
  tokenHash: string;
  invitedBy: string | null;
  expiresAt: Date;
  acceptedBy: string | null;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};
type Where = Record<string, unknown>;

export const EDU: AppOrgsCaller = { clientId: 'inite-education', prefix: 'edu-' };
export const SHOP: AppOrgsCaller = { clientId: 'inite-shop', prefix: 'shp-' };

export function p2002() {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

const pending = (i: Invite, w: Where) =>
  (!('acceptedAt' in w) || i.acceptedAt === null) &&
  (!('revokedAt' in w) || i.revokedAt === null) &&
  (!w.expiresAt || i.expiresAt > (w.expiresAt as { gt: Date }).gt);

function orgModel(orgs: Org[]) {
  const unique = (data: Partial<Org>, selfId?: string) => {
    for (const o of orgs) {
      if (o.id === selfId) continue;
      if (data.slug !== undefined && o.slug === data.slug) throw p2002();
      if (data.companyId !== undefined && o.companyId === data.companyId) throw p2002();
    }
  };
  return {
    findUnique: jest.fn(
      async ({ where }: { where: Partial<Org> }) =>
        orgs.find((o) => (where.slug ? o.slug === where.slug : o.companyId === where.companyId)) ??
        null,
    ),
    findMany: jest.fn(async ({ where }: { where: { companyId: { startsWith: string } } }) =>
      orgs.filter((o) => o.companyId.startsWith(where.companyId.startsWith)),
    ),
    create: jest.fn(async ({ data }: { data: Omit<Org, 'id'> }) => {
      unique(data);
      const row = { id: `00000000-0000-4000-8000-00000000000${orgs.length + 1}`, ...data };
      orgs.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<Org> }) => {
      unique(data, where.id);
      const row = orgs.find((o) => o.id === where.id)!;
      return Object.assign(row, data);
    }),
  };
}

function memberModel(members: Member[], orgs: Org[], users: User[]) {
  const key = (w: Where) => w.userId_organizationId as { userId: string; organizationId: string };
  const find = (w: Where) =>
    members.find((m) => m.userId === key(w).userId && m.organizationId === key(w).organizationId);
  const shaped = (m: Member) => ({
    ...m,
    user: { did: users.find((u) => u.id === m.userId)!.did },
    organization: orgs.find((o) => o.id === m.organizationId)!,
  });
  return {
    findUnique: jest.fn(async ({ where }: { where: Where }) => find(where) ?? null),
    findMany: jest.fn(async ({ where }: { where: Where }) =>
      members
        .filter((m) => !where.organizationId || m.organizationId === where.organizationId)
        .filter((m) => !where.userId || m.userId === where.userId)
        .filter((m) => !where.status || m.status === where.status)
        .map(shaped)
        .filter((m) => {
          const scope = where.organization as { companyId: { startsWith: string } } | undefined;
          return !scope || m.organization.companyId.startsWith(scope.companyId.startsWith);
        }),
    ),
    count: jest.fn(
      async ({ where }: { where: Where & { userId?: { not: string } } }) =>
        members.filter(
          (m) =>
            m.organizationId === where.organizationId &&
            (where.role === undefined || m.role === where.role) &&
            m.status === where.status &&
            m.userId !== where.userId?.not,
        ).length,
    ),
    update: jest.fn(async (a: { where: Where; data: Partial<Member> }) =>
      Object.assign(find(a.where)!, a.data),
    ),
    upsert: jest.fn(
      async (a: { where: Where; create: Member; update: Pick<Member, 'role' | 'status'> }) => {
        const row = find(a.where);
        if (row) return Object.assign(row, a.update);
        members.push({ ...a.create });
        return a.create;
      },
    ),
    delete: jest.fn(async ({ where }: { where: Where }) => {
      members.splice(members.indexOf(find(where)!), 1);
    }),
  };
}

function roleModel(roles: Role[]) {
  const find = (w: Where) => {
    const k = w.organizationId_slug as { organizationId: string; slug: string };
    return roles.find((r) => r.organizationId === k.organizationId && r.slug === k.slug);
  };
  return {
    findUnique: jest.fn(async ({ where }: { where: Where }) => find(where) ?? null),
    findMany: jest.fn(async ({ where }: { where: Where }) =>
      roles.filter((r) => r.organizationId === where.organizationId),
    ),
    upsert: jest.fn(
      async (a: { where: Where; create: Role; update: Pick<Role, 'name' | 'permissions'> }) => {
        const row = find(a.where);
        if (row) return Object.assign(row, a.update);
        roles.push({ ...a.create });
        return a.create;
      },
    ),
  };
}

function inviteModel(invites: Invite[], orgs: Org[]) {
  return {
    create: jest.fn(
      async ({
        data,
      }: {
        data: Omit<Invite, 'id' | 'acceptedBy' | 'acceptedAt' | 'revokedAt' | 'createdAt'>;
      }) => {
        if (invites.some((i) => i.tokenHash === data.tokenHash)) throw p2002();
        const row: Invite = {
          id: `10000000-0000-4000-8000-00000000000${invites.length + 1}`,
          acceptedBy: null,
          acceptedAt: null,
          revokedAt: null,
          createdAt: new Date(),
          ...data,
        };
        invites.push(row);
        return row;
      },
    ),
    findMany: jest.fn(async ({ where }: { where: Where }) =>
      invites.filter((i) => i.organizationId === where.organizationId && pending(i, where)),
    ),
    findFirst: jest.fn(
      async ({ where }: { where: Where }) =>
        invites.find((i) => i.id === where.id && i.organizationId === where.organizationId) ?? null,
    ),
    findUnique: jest.fn(async ({ where }: { where: { tokenHash: string } }) => {
      const i = invites.find((x) => x.tokenHash === where.tokenHash);
      return i ? { ...i, organization: orgs.find((o) => o.id === i.organizationId)! } : null;
    }),
    updateMany: jest.fn(async ({ where, data }: { where: Where; data: Partial<Invite> }) => {
      const hit = invites.filter((i) => i.id === where.id && pending(i, where));
      hit.forEach((i) => Object.assign(i, data));
      return { count: hit.length };
    }),
  };
}

export function world(
  seed: { orgs?: Org[]; users?: User[] } = {},
  env: Record<string, string> = {},
) {
  const orgs = (seed.orgs ?? []).map((o) => ({ ...o }));
  const users = seed.users ?? [];
  const members: Member[] = [];
  const roles: Role[] = [];
  const invites: Invite[] = [];
  const keys: KeyRow[] = [];
  const events: SecurityEventRecord[] = [];
  const prisma: Record<string, unknown> = {
    organization: orgModel(orgs),
    user: {
      findUnique: jest.fn(
        async ({ where }: { where: { did: string } }) =>
          users.find((u) => u.did === where.did) ?? null,
      ),
    },
    membership: memberModel(members, orgs, users),
    orgRole: roleModel(roles),
    orgInvite: inviteModel(invites, orgs),
    apiKey: apiKeyTable(keys),
    securityEvent: {
      create: jest.fn(async ({ data }: { data: SecurityEventRecord }) => void events.push(data)),
    },
    $queryRaw: jest.fn(async () => []),
  };
  // A transaction that throws leaves the store as it was, as Postgres rolls back.
  const tables = [orgs, members, roles, invites, keys, events] as unknown[][];
  prisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown): Promise<unknown> => {
    const before = tables.map((t) => t.map((row) => structuredClone(row)));
    try {
      return await fn(prisma);
    } catch (err) {
      tables.forEach((t, i) => t.splice(0, t.length, ...before[i]!));
      throw err;
    }
  });
  const audit = {
    record: jest.fn(
      async (_e: { event: string; success: boolean; errorMessage?: string | null }) => undefined,
    ),
  };
  const core = new AppOrgsCore(
    prisma as unknown as PrismaService,
    audit as unknown as OAuthAuditService,
    fakeSettings(env),
  );
  return {
    prisma,
    orgs,
    members,
    roles,
    invites,
    keys,
    events,
    audit,
    svc: {
      orgs: new AppOrgsService(core),
      members: new AppOrgMembersService(core),
      invites: new AppOrgInvitesService(core),
    },
  };
}

export const ADA: User = {
  id: 'u-ada',
  did: 'did:key:ada',
  email: 'Ada@Example.org',
  emailVerified: true,
};
export const BOB: User = {
  id: 'u-bob',
  did: 'did:key:bob',
  email: 'bob@example.org',
  emailVerified: true,
};
export const EVE: User = {
  id: 'u-eve',
  did: 'did:key:eve',
  email: 'eve@example.org',
  emailVerified: false,
};

/** The refusal's [status, code], or the value when there was none. */
export const refusal = (p: Promise<unknown>) =>
  p.then(
    (v) => v,
    (e: { status?: number; code?: string }) => [e.status, e.code],
  );

/** Rule 11 in one step: the product adds the person and the person accepts (either mode). */
export async function join(
  svc: ReturnType<typeof world>['svc'],
  slug: string,
  m: { sub: string; role: string },
) {
  await svc.members.put(EDU, slug, m);
  return svc.members.accept({ ...EDU, actor: m.sub }, slug, m.sub);
}
