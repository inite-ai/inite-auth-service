import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import type { User } from '@prisma/client';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { OAuthM2mService } from '../oauth-m2m.service';
import { issuedRoles } from '../issued-roles';
import { exchangeableScopes, userScope } from '../admin-scopes';
import { PrismaService } from '../../prisma/prisma.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';

/**
 * A role in one's own organisation is not a platform role.
 *
 * `roles` was the union of the account's roles and the person's role in every
 * organisation they belonged to, naming none of them. Anyone can own an
 * organisation and be made `admin` of another by its owner, so their token
 * said `roles: ["admin"]`, and a resource server that read the array as a
 * platform role let them in. The same for the bare `admin` scope, which a
 * client's allow-list handed to every person who signed in through it.
 */
describe('issued roles and scopes: an organisation role is not a platform role', () => {
  const stranger = { id: 'u1', did: 'did:key:zU1', email: 'a@b.test', metadata: { didPublicKey: 'k' } } as unknown as User;
  const operator = { ...stranger, id: 'u0', metadata: { roles: ['user', 'admin', 'superadmin'], isAdmin: true } } as unknown as User;
  let signed: Array<Record<string, unknown>>;

  function issuer(memberships: unknown[], client: Record<string, unknown> = { clientId: 'inite-rent', companyId: null, operatorClaims: true }) {
    signed = [];
    const jwt = { sign: (p: Record<string, unknown>) => (signed.push(p), 'jwt') } as unknown as JwtService;
    const config = { get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')) } as unknown as ConfigService;
    const prisma = {
      oAuthClient: { findUnique: jest.fn().mockResolvedValue(client) },
      refreshToken: { create: jest.fn().mockImplementation(({ data }: { data: unknown }) => data) },
      membership: { findMany: jest.fn().mockResolvedValue(memberships) },
    };
    return new OAuthTokenIssuerService(prisma as unknown as PrismaService, jwt, config, fakeSettings({ RBAC_TOKEN_CLAIMS_ENABLED: 'true' }));
  }

  const org = (id: string, role: string) => ({
    organizationId: id,
    role,
    organization: { id, companyId: `co_${id}`, slug: id, metadata: null },
  });

  it('a self-registered owner of a personal organisation gets `owner`, never `admin`', async () => {
    await issuer([org('personal', 'owner')]).generateTokens({ user: stranger, clientId: 'inite-rent', scope: 'openid' });
    for (const claims of signed) {
      expect(claims.roles).toEqual(['owner']);
      expect(claims.org_role).toBe('owner');
      expect(claims.platform_role).toBeUndefined();
    }
  });

  it('the admin of an organisation has it in org_role, with org_id, and not in roles', async () => {
    await issuer([org('acme', 'admin')]).generateTokens({ user: stranger, clientId: 'inite-rent', scope: 'openid' });
    for (const claims of signed) {
      expect(claims.roles).toEqual(['user']);
      expect(claims).toMatchObject({ org_id: 'acme', org_role: 'admin' });
      expect(claims.platform_role).toBeUndefined();
    }
  });

  // Not the system role `admin`: a word somebody wrote on the membership.
  it.each(['superadmin', 'Admin', 'SUPERADMIN', 'partner', 'staff', 'operator', 'platform-ops'])(
    'a membership role named %s is in no claim under that name',
    async (role) => {
      await issuer([org('acme', role)]).generateTokens({ user: stranger, clientId: 'inite-rent', scope: 'openid' });
      for (const claims of signed) {
        expect(claims.roles).toEqual(['user']);
        expect(claims).toMatchObject({ org_id: 'acme', org_role: `custom:${role}` });
        expect(claims.platform_role).toBeUndefined();
      }
    },
  );

  it("an organisation's own role with an ordinary name is said as it is", async () => {
    await issuer([org('acme', 'trainer')]).generateTokens({ user: stranger, clientId: 'inite-rent', scope: 'openid' });
    for (const claims of signed) {
      expect(claims.roles).toEqual(['trainer']);
      expect(claims.org_role).toBe('trainer');
    }
  });

  it('a role held in another organisation is not in the token at all', async () => {
    // Owner of a personal org, admin of a second, member of the one the client is for.
    const memberships = [org('personal', 'owner'), org('second', 'admin'), org('acme', 'member')];
    await issuer(memberships, { companyId: 'co_acme' }).generateTokens({ user: stranger, clientId: 'acme-app', scope: 'openid' });
    for (const claims of signed) {
      expect(claims.roles).toEqual(['member']);
      expect(claims).toMatchObject({ org_id: 'acme', org_role: 'member' });
    }
  });

  it('an `admin` written on the account itself is not issued without the superadmin signal', async () => {
    const scopedAdmin = { ...stranger, metadata: { roles: ['user', 'admin'], isAdmin: true, companyId: 'co_acme' } } as unknown as User;
    await issuer([org('acme', 'owner')]).generateTokens({ user: scopedAdmin, clientId: 'inite-rent', scope: 'openid' });
    expect(signed[0]!.roles).toEqual(['user', 'owner']);
    expect(signed[0]!.platform_role).toBeUndefined();
  });

  it('a platform operator keeps `admin` in roles, beside platform_role', async () => {
    await issuer([org('personal', 'owner')]).generateTokens({ user: operator, clientId: 'inite-rent', scope: 'openid' });
    for (const claims of signed) {
      expect(claims.roles).toEqual(['user', 'admin', 'superadmin', 'owner']);
      expect(claims.platform_role).toBe('superadmin');
    }
  });

  it('issuedRoles falls back to ["user"] and keeps account roles such as partner', () => {
    expect(issuedRoles({ user: stranger, accountRoles: [], orgRole: 'admin' })).toEqual(['user']);
    expect(issuedRoles({ user: stranger, accountRoles: ['user', 'partner', 'partner:ana'] })).toEqual(['user', 'partner', 'partner:ana']);
  });

  describe('scopes of a person', () => {
    const asked = 'openid admin brain:admin orgs:manage roles:partner customer-lane:orgs scim:write brain:read';

    it('an owner keeps the scopes of their own tenant, not `admin` and not a machine door', () => {
      expect(userScope(asked, { user: stranger, orgRole: 'owner' })).toBe('openid brain:admin brain:read');
    });

    it('a member gets neither', () => {
      expect(userScope(asked, { user: stranger, orgRole: 'member' })).toBe('openid brain:read');
    });

    it('an operator gets `admin`, and still no machine door', () => {
      expect(userScope(asked, { user: operator, orgRole: null })).toBe('openid admin brain:admin brain:read');
    });

    it('the token a first-party client with `admin` on its list issues to a stranger has no `admin`', async () => {
      const issued = await issuer([org('personal', 'owner')]).generateTokens({ user: stranger, clientId: 'some-admin-panel', scope: 'openid admin' });
      expect(issued.scope).toBe('openid');
      expect(signed[0]!.scope).toBe('openid');
    });

    it('token exchange drops them from a person’s subject token too', () => {
      const scopes = asked.split(' ');
      expect(exchangeableScopes({ userId: 'u1', org_role: 'owner' }, scopes)).toEqual(['openid', 'brain:admin', 'brain:read']);
      expect(exchangeableScopes({ userId: 'u1', platform_role: 'superadmin' }, scopes)).toEqual(['openid', 'admin', 'brain:admin', 'brain:read']);
      // A machine subject is bounded by its client's allow-list, as before.
      expect(exchangeableScopes({ sub: 'svc' }, scopes)).toEqual(scopes);
    });
  });

  it('token exchange carries org_role and demo with roles, so the target is not left with roles alone', async () => {
    const jwt = new JwtService({ secret: 'test-only-secret' });
    const config = { get: (_k: string, d?: string) => d ?? '' } as unknown as ConfigService;
    const jwks = { isRs256Enabled: () => false } as never;
    const m2m = new OAuthM2mService(jwt, config, jwks, fakeSettings({}));
    const subjectToken = jwt.sign({
      sub: 'did:key:zU1', userId: 'u1', scope: 'openid brain:read', roles: ['user'],
      org: 'co_acme', org_id: 'acme', org_role: 'admin', org_slug: 'acme', demo: true,
      client_id: 'bff',
    }, { expiresIn: 600 });
    const out = await m2m.exchangeToken({
      client: { clientId: 'bff', allowedScopes: [], allowedAudiences: ['brain'] } as never,
      subjectToken,
      subjectTokenType: 'urn:ietf:params:oauth:token-type:access_token',
      audience: 'brain',
    } as never);
    const claims = jwt.verify<Record<string, unknown>>(out.accessToken);
    expect(claims).toMatchObject({ roles: ['user'], org_id: 'acme', org_role: 'admin', org_slug: 'acme', demo: true });
    expect(claims.platform_role).toBeUndefined();
  });
});
