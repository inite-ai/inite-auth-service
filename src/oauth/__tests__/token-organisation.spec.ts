import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import type { User } from '@prisma/client';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { chooseTokenMembership, type TokenMembership } from '../token-organisation';
import { exchangeableWithoutOrganisation, worksInOrganisation } from '../scope-entitlement';
import { claimedOrgRole, isReservedRoleName } from '../../rbac/reserved-roles';
import { parseRoleInput } from '../../app-orgs/app-orgs.input';
import { PrismaService } from '../../prisma/prisma.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';

/**
 * Which organisation a person's token names, and what being named in it is
 * worth: a shop's customer is not the shop, one product's team is not
 * another product's tenant, and a role's name is not the organisation
 * owner's to choose when it means something outside the organisation.
 */

type Row = TokenMembership & {
  organizationId: string;
  organization: { id: string; companyId: string; slug: string; metadata: unknown };
};

let n = 0;
function row(companyId: string, role: string, o: { metadata?: unknown; day?: number } = {}): Row {
  n += 1;
  const id = `org-${companyId}`;
  return {
    id: `m-${String(n).padStart(4, '0')}`,
    role,
    createdAt: new Date(Date.UTC(2026, 0, o.day ?? n)),
    organizationId: id,
    organization: { id, companyId, slug: companyId.replace(/[:_]/g, '-'), metadata: o.metadata ?? null },
  };
}

const appOrg = (client: string, tenant: string, role: string, day?: number) =>
  row(`${client}:${tenant}`, role, { metadata: { app: { owner: client, tenantId: tenant } }, day });
const workspace = (day?: number) => row('co_u_abc', 'owner', { metadata: { personal: true }, day });

const BRAIN = { clientId: 'brain-landing', tenant: null, customerLane: false };
const companyOf = (m: TokenMembership | null) => m?.organization.companyId ?? null;

describe('which organisation a token names', () => {
  it("the client's tenant first, whatever else the person belongs to", () => {
    const rows = [workspace(1), row('co_acme', 'member', { day: 9 })];
    expect(companyOf(chooseTokenMembership(rows, { ...BRAIN, tenant: 'co_acme' }))).toBe('co_acme');
  });

  it('a customer membership is named only through a customer-lane client', () => {
    const shop = row('inite-food:t1', 'customer');
    const lane = { clientId: 'inite-food', tenant: 'inite-food:t1', customerLane: true };
    expect(companyOf(chooseTokenMembership([shop], lane))).toBe('inite-food:t1');
    // Not as the fallback of another client, and not by a tenant client that is no storefront.
    expect(chooseTokenMembership([shop], BRAIN)).toBeNull();
    expect(chooseTokenMembership([shop], { ...lane, customerLane: false })).toBeNull();
    // Nor does it hide the person's own workspace because it came first.
    expect(companyOf(chooseTokenMembership([shop, workspace()], BRAIN))).toBe('co_u_abc');
  });

  it("another product's team is never the fallback; the product's own is, before the workspace", () => {
    const rows = [appOrg('inite-education', 'rto', 'learner', 1), workspace(2)];
    expect(companyOf(chooseTokenMembership(rows, BRAIN))).toBe('co_u_abc');
    expect(chooseTokenMembership([rows[0]!], BRAIN)).toBeNull();
    const edu = { clientId: 'inite-education', tenant: null, customerLane: false };
    expect(companyOf(chooseTokenMembership(rows, edu))).toBe('inite-education:rto');
  });

  it('the choice does not depend on the order the rows come in', () => {
    const rows = [row('co_b', 'member', { day: 5 }), row('co_a', 'admin', { day: 3 }), workspace(8)];
    const same = [row('co_x', 'member', { day: 4 }), row('co_y', 'member', { day: 4 })];
    for (const list of [rows, [...rows].reverse()]) {
      expect(companyOf(chooseTokenMembership(list, BRAIN))).toBe('co_u_abc');
      expect(companyOf(chooseTokenMembership(list.filter((m) => m.role !== 'owner'), BRAIN))).toBe('co_a');
    }
    // Equal dates: the membership id decides, the same way round every time.
    expect(companyOf(chooseTokenMembership(same, BRAIN))).toBe('co_x');
    expect(companyOf(chooseTokenMembership([...same].reverse(), BRAIN))).toBe('co_x');
  });
});

describe('a customer of an organisation does not work in it', () => {
  const on = fakeSettings({ RBAC_TOKEN_CLAIMS_ENABLED: 'true', PRODUCT_SCOPES_REQUIRE_ORGANISATION: 'true' });

  it('one rule for the issuer and for token exchange', () => {
    expect(worksInOrganisation({ org: 'co_acme', orgRole: 'member' })).toBe(true);
    expect(worksInOrganisation({ org: 'co_acme', orgRole: 'customer' })).toBe(false);
    expect(worksInOrganisation({ orgRole: 'owner' })).toBe(false);
  });

  it("a customer's token passes no product scope on in an exchange", () => {
    const asked = ['openid', 'brain:read', 'fund:read', 'wallet:pay'];
    const customer = { userId: 'u1', org: 'inite-food:t1', org_role: 'customer' };
    expect(exchangeableWithoutOrganisation(on, customer, asked)).toEqual(['openid', 'wallet:pay']);
    expect(exchangeableWithoutOrganisation(on, { ...customer, org_role: 'member' }, asked)).toEqual(asked);
  });
});

describe('at the token issuer', () => {
  const user = { id: 'u1', did: 'did:key:zU1', email: 'a@b.test', metadata: null } as unknown as User;
  const ASKED = 'openid profile brain:read fund:read';

  function issue(memberships: Row[], client: Record<string, unknown>, tenant?: string) {
    const signed: Array<Record<string, unknown>> = [];
    const jwt = { sign: (p: Record<string, unknown>) => (signed.push(p), 'jwt') } as unknown as JwtService;
    const config = {
      get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')),
    } as unknown as ConfigService;
    const findMany = jest.fn().mockResolvedValue(memberships);
    const prisma = {
      oAuthClient: { findUnique: jest.fn().mockResolvedValue(client) },
      refreshToken: { create: jest.fn().mockImplementation(({ data }: { data: unknown }) => data) },
      membership: { findMany },
    };
    const service = new OAuthTokenIssuerService(
      prisma as unknown as PrismaService,
      jwt,
      config,
      fakeSettings({ RBAC_TOKEN_CLAIMS_ENABLED: 'true', PRODUCT_SCOPES_REQUIRE_ORGANISATION: 'true' }),
    );
    return service
      .generateTokens({ user, clientId: String(client.clientId), scope: ASKED, tenant })
      .then((tokens) => ({ tokens, access: signed[0]!, findMany }));
  }

  it("a shop's customer signing in to another product is not named as the shop, and gets no product scope", async () => {
    const { tokens, access } = await issue([row('inite-food:t1', 'customer')], {
      clientId: 'brain-landing',
      companyId: null,
      customerLane: false,
    });
    expect(access.org).toBeUndefined();
    expect(access.org_role).toBeUndefined();
    expect(tokens.scope).toBe('openid profile');
  });

  it("through the shop's own storefront the token names the shop, as a customer, with identity scopes only", async () => {
    const { tokens, access } = await issue(
      [row('inite-food:t1', 'customer')],
      { clientId: 'inite-food', companyId: null, customerLane: true },
      'inite-food:t1',
    );
    expect(access).toMatchObject({ org: 'inite-food:t1', org_role: 'customer', roles: ['user'] });
    expect(tokens.scope).toBe('openid profile');
  });

  it('reads active memberships only, in a fixed order', async () => {
    const { findMany } = await issue([row('co_acme', 'member')], { clientId: 'x', companyId: 'co_acme' });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1', status: 'active' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
  });
});

describe('reserved role names', () => {
  it.each(['partner', 'staff', 'operator', 'support', 'moderator', 'superadmin', 'root', 'user', 'platform', 'platform-admin', 'inite-staff', 'Partner'])(
    '%s is reserved',
    (name) => expect(isReservedRoleName(name)).toBe(true),
  );

  it('an organisation cannot define a role under one, nor under a system role', () => {
    for (const slug of ['partner', 'staff', 'operator', 'superadmin', 'platform-ops', 'owner', 'admin']) {
      expect(() => parseRoleInput(slug, { name: 'X', permissions: [] })).toThrow(
        expect.objectContaining({ code: 'reserved_role' }),
      );
    }
    expect(parseRoleInput('trainer', { name: 'Trainer', permissions: [] }).name).toBe('Trainer');
  });

  it('a row that already holds one is said as custom:<name>; system and ordinary roles as they are', () => {
    expect(claimedOrgRole('partner')).toBe('custom:partner');
    expect(claimedOrgRole('owner')).toBe('owner');
    expect(claimedOrgRole('admin')).toBe('admin');
    expect(claimedOrgRole('customer')).toBe('customer');
    expect(claimedOrgRole('trainer')).toBe('trainer');
  });
});
