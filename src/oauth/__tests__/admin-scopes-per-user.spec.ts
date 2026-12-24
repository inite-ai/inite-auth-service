import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import type { OAuthClient, User } from '@prisma/client';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { OAuthM2mService } from '../oauth-m2m.service';
import { PrismaService } from '../../prisma/prisma.service';
import { JwksService } from '../../common/jwks.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { ADMIN_LEVEL_SCOPES, exchangeableScopes, holdsAdminScopes, userScope } from '../admin-scopes';
import { BRAIN_SCOPES, DCR_VERTICAL_SCOPES, permittedScopes } from '../oauth-scopes.registry';

/**
 * Admin-level scopes are per person, not per client. A client's allowedScopes
 * answered the same for everyone who signed in through it, so a first-party
 * client with `brain:admin` on its list (no consent screen) gave that scope
 * to any account. Now only an owner or admin of the organisation the token
 * names, or a platform operator, is issued one.
 */
const ASKED = 'openid profile brain:read brain:write brain:admin brain:read_pii';
const PLAIN = 'openid profile brain:read brain:write';

/** The first-party client whose allow-list carries the admin scopes. */
const client = {
  clientId: 'brain-landing',
  firstParty: true,
  allowedScopes: ['brain:read', 'brain:write', 'brain:admin', 'brain:read_pii'],
};

const person = (metadata: unknown = null) =>
  ({ id: 'u1', did: 'did:key:zU1', email: 'a@b.test', metadata }) as unknown as User;

const membership = (role: string, companyId = 'co_acme') => ({
  organizationId: `org-${companyId}`,
  role,
  organization: { id: `org-${companyId}`, companyId, slug: companyId, metadata: null },
});

function issuer(memberships: unknown[], env: Record<string, string> = { RBAC_TOKEN_CLAIMS_ENABLED: 'true' }) {
  const signed: Array<Record<string, unknown>> = [];
  const stored: Array<{ scope: string }> = [];
  const jwt = { sign: (p: Record<string, unknown>) => (signed.push(p), 'jwt') } as unknown as JwtService;
  const config = {
    get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')),
  } as unknown as ConfigService;
  const prisma = {
    oAuthClient: { findUnique: jest.fn().mockResolvedValue({ clientId: 'brain-app', companyId: 'co_acme', operatorClaims: true }) },
    refreshToken: {
      create: jest.fn().mockImplementation(({ data }: { data: { scope: string } }) => (stored.push(data), data)),
    },
    membership: { findMany: jest.fn().mockResolvedValue(memberships) },
  };
  const service = new OAuthTokenIssuerService(prisma as unknown as PrismaService, jwt, config, fakeSettings(env));
  return { service, signed, stored };
}

/** Issue as the code grant does: the client rule first, then the issuer. */
async function issue(memberships: unknown[], user = person(), env?: Record<string, string>) {
  const { service, signed, stored } = issuer(memberships, env);
  const tokens = await service.generateTokens({
    user,
    clientId: client.clientId,
    scope: permittedScopes(client, ASKED).join(' '),
  });
  return { tokens, access: signed[0]!, stored: stored[0]! };
}

describe('admin-level scopes are issued per person', () => {
  it('names the admin-level scopes, all of them registered and none open to self-registration', () => {
    expect(ADMIN_LEVEL_SCOPES).toEqual(expect.arrayContaining(['brain:admin', 'brain:read_pii']));
    for (const s of ADMIN_LEVEL_SCOPES) {
      expect(BRAIN_SCOPES).toContain(s);
      expect(DCR_VERTICAL_SCOPES).not.toContain(s);
    }
  });

  it('the client rule alone still lets the client ask (the hole this closes)', () => {
    expect(permittedScopes(client, ASKED)).toEqual(expect.arrayContaining(['brain:admin', 'brain:read_pii']));
  });

  it("a customer of the client's tenant is not named as its member by a client that is no storefront", async () => {
    const { tokens, access, stored } = await issue([membership('customer')]);
    expect(access.org).toBeUndefined();
    expect(access.org_role).toBeUndefined();
    // No organisation they work in, so no product scope either (scope-entitlement.ts).
    expect(access.scope).toBe('openid profile');
    expect(tokens.scope).toBe('openid profile');
    expect(stored.scope).toBe('openid profile');
  });

  it.each(['member', 'viewer'])(
    'a %s of the org gets the token without them: access token, response and refresh token agree',
    async (role) => {
      const { tokens, access, stored } = await issue([membership(role)]);
      expect(access.org_role).toBe(role);
      expect(access.scope).toBe(PLAIN);
      expect(tokens.scope).toBe(PLAIN);
      expect(stored.scope).toBe(PLAIN);
    },
  );

  it.each(['owner', 'admin'])('an %s of the org the token names keeps them', async (role) => {
    const { tokens, access, stored } = await issue([membership(role)]);
    expect(access).toMatchObject({ org: 'co_acme', org_role: role, scope: ASKED });
    expect(tokens.scope).toBe(ASKED);
    expect(stored.scope).toBe(ASKED);
  });

  it('being admin of another org does not count: the role is the one in the token’s org', async () => {
    const { access } = await issue([membership('member', 'co_acme'), membership('owner', 'co_other')]);
    expect(access).toMatchObject({ org: 'co_acme', org_role: 'member', scope: PLAIN });
  });

  it('a person whose token names no organisation gets none', async () => {
    // By this rule alone the admin-level scopes go and the rest stay...
    const alone = { RBAC_TOKEN_CLAIMS_ENABLED: 'true', PRODUCT_SCOPES_REQUIRE_ORGANISATION: 'false' };
    expect((await issue([], person(), alone)).access.scope).toBe(PLAIN);
    // ...and by default no product scope is issued without an organisation
    // at all (scope-entitlement.ts, product-scopes-need-organisation.spec.ts).
    expect((await issue([])).access.scope).toBe('openid profile');
    // Without org claims at all (RBAC_TOKEN_CLAIMS_ENABLED off) there is no org to administer.
    const off = await issue([membership('owner')], person(), {});
    expect(off.access.org).toBeUndefined();
    expect(off.access.scope).toBe(PLAIN);
  });

  it('an `admin` in metadata.roles of a tenant-scoped admin is not an org role', async () => {
    const scoped = person({ roles: ['admin'], companyId: 'co_acme' });
    const { access } = await issue([membership('member')], scoped);
    expect(access.platform_role).toBeUndefined();
    expect(access.scope).toBe(PLAIN);
  });

  it('a platform operator keeps them and is named by platform_role', async () => {
    const { access } = await issue([membership('member')], person({ roles: ['superadmin'] }));
    expect(access).toMatchObject({ platform_role: 'superadmin', scope: ASKED });
  });

  it('the owner of a personal workspace keeps administering their own tenant', async () => {
    const { access } = await issue([membership('owner', 'co_u_0123456789abcdef')]);
    expect(access).toMatchObject({ org: 'co_u_0123456789abcdef', org_role: 'owner', scope: ASKED });
  });

  it('a rotation narrows a token issued before the rule', async () => {
    // RefreshGrant re-issues through generateTokens with the stored scope.
    const { service, signed, stored } = issuer([membership('member')]);
    await service.generateTokens({ user: person(), clientId: client.clientId, scope: ASKED, rotatedFrom: 'rt-old' });
    expect(signed[0]!.scope).toBe(PLAIN);
    expect(stored[0]!.scope).toBe(PLAIN);
  });

  it('the pure rule: only admin-level scopes are dropped, order kept', () => {
    const user = person();
    expect(userScope('brain:erase openid brain:forget brain:retention brain:tenants fund:write', { user })).toBe(
      'openid fund:write',
    );
    expect(userScope(null, { user })).toBe('');
    expect(holdsAdminScopes({ user, orgRole: 'owner' })).toBe(true);
    expect(holdsAdminScopes({ user, orgRole: 'member' })).toBe(false);
    expect(holdsAdminScopes({ user, orgRole: null })).toBe(false);
  });
});

/**
 * Token exchange (RFC 8693) is bounded by the subject token. A person's
 * subject token passes admin-level scopes on only when it says the person
 * administers its org or the platform, and the exchanged token names a
 * platform operator the way the subject token did.
 */
describe('token exchange keeps the per-person rule and the platform_role claim', () => {
  const jwt = new JwtService({ secret: 'test-only-signing-secret-of-32-chars!' });
  const service = new OAuthM2mService(
    jwt,
    { get: (_k: string, d?: string) => d ?? '' } as unknown as ConfigService,
    { isRs256Enabled: () => false } as unknown as JwksService,
    fakeSettings({}),
  );
  const bff = {
    clientId: 'bff',
    allowedScopes: ['brain:read', 'brain:admin', 'brain:read_pii'],
    allowedAudiences: ['brain'],
    customClaims: null,
  } as unknown as OAuthClient;
  const subjectToken = (claims: Record<string, unknown>) =>
    jwt.sign(
      // A person's access token issued to the exchanging client (exchange-subject.ts).
      { sub: 'did:key:zU1', userId: 'u1', client_id: 'bff', org: 'co_acme', org_id: 'org-acme', roles: ['user'], ...claims },
      { expiresIn: 600 },
    );
  const exchange = async (claims: Record<string, unknown>, requestedScope?: string) => {
    const out = await service.exchangeToken({
      client: bff,
      subjectToken: subjectToken(claims),
      subjectTokenType: 'urn:ietf:params:oauth:token-type:access_token',
      requestedScope,
    } as never);
    return jwt.decode<Record<string, unknown>>(out.accessToken);
  };
  const withAdmin = 'brain:read brain:admin brain:read_pii';

  it('carries platform_role for a platform operator, and for nobody else', async () => {
    const operator = await exchange({ userId: 'u1', scope: 'brain:read', platform_role: 'superadmin' });
    expect(operator.platform_role).toBe('superadmin');
    expect(operator).toMatchObject({ org: 'co_acme', org_id: 'org-acme', sub: 'did:key:zU1' });

    const member = await exchange({ userId: 'u1', scope: 'brain:read', org_role: 'member' });
    expect(member).not.toHaveProperty('platform_role');
    // Only the value the issuer writes is carried.
    const odd = await exchange({ userId: 'u1', scope: 'brain:read', platform_role: 'owner' });
    expect(odd).not.toHaveProperty('platform_role');
  });

  it('a member’s token cannot be exchanged into admin-level scopes, even one that still carries them', async () => {
    const stale = { userId: 'u1', scope: withAdmin, org_role: 'member' };
    expect((await exchange(stale)).scope).toBe('brain:read');
    await expect(exchange(stale, 'brain:admin')).rejects.toMatchObject({ status: 400 });
    await expect(exchange({ userId: 'u1', scope: withAdmin }, 'brain:read_pii')).rejects.toMatchObject({
      status: 400,
    });
  });

  it('an org admin’s and an operator’s token keep them across the exchange', async () => {
    expect((await exchange({ userId: 'u1', scope: withAdmin, org_role: 'admin' })).scope).toBe(withAdmin);
    expect((await exchange({ userId: 'u1', scope: withAdmin, platform_role: 'superadmin' })).scope).toBe(withAdmin);
  });

  it('a machine subject token is bounded by its client alone, as before', () => {
    expect(exchangeableScopes({ sub: 'co_acme', scope: withAdmin }, withAdmin.split(' '))).toEqual(
      withAdmin.split(' '),
    );
  });
});
