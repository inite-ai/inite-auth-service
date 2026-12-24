import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { PrismaService } from '../../prisma/prisma.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { PersonalWorkspaceService } from '../personal-workspace.service';
import { personalWorkspaceCompanyId } from '../personal-workspace';
import type { User } from '@prisma/client';

/**
 * First-use workspace provisioning, at the seam that matters: what ends
 * up in the `org` claim.
 *
 * A user who arrives from an MCP client has no membership, so without
 * this the token carries no org, the resource server has no tenant, and
 * a correct OAuth flow dead-ends in a 401 the user cannot act on. The
 * tests below pin the three ways it must stay narrow: off by default,
 * only for a provisioning vertical, and never at the cost of the login.
 */
describe('personal workspace provisioning in the token issuer', () => {
  const user = { id: 'u1', did: 'did:inite:abc', email: 'a@b.com' } as unknown as User;
  const expectedCompanyId = personalWorkspaceCompanyId('u1');

  let signed: Array<Record<string, unknown>>;
  let prisma: {
    oAuthClient: { findUnique: jest.Mock };
    refreshToken: { create: jest.Mock; findUnique: jest.Mock; updateMany: jest.Mock };
    membership: { findMany: jest.Mock; upsert: jest.Mock };
    organization: { upsert: jest.Mock };
    user: { findUnique: jest.Mock };
  };

  function makeIssuer(flags: Record<string, string | undefined>): OAuthTokenIssuerService {
    signed = [];
    const jwt = {
      sign: (payload: Record<string, unknown>) => {
        signed.push(payload);
        return 'signed.jwt';
      },
    } as unknown as JwtService;
    const config = {
      get: (k: string, d?: string) =>
        k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? ''),
    } as unknown as ConfigService;
    prisma = {
      oAuthClient: { findUnique: jest.fn().mockResolvedValue({ companyId: null }) },
      refreshToken: {
        create: jest.fn().mockImplementation(({ data }: { data: unknown }) => data),
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      // No membership: the state every brand-new user is in.
      membership: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn() },
      organization: {
        upsert: jest.fn().mockResolvedValue({ id: 'org-1', companyId: expectedCompanyId }),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ email: 'a@b.com', emailVerified: true }) },
    };
    const settings = fakeSettings(flags);
    return new OAuthTokenIssuerService(
      prisma as unknown as PrismaService,
      jwt,
      config,
      settings,
      undefined,
      new PersonalWorkspaceService(prisma as unknown as PrismaService, settings),
    );
  }

  const accessClaims = () => signed[0]!;

  it('gives a user with no organisation one, and stamps it as the tenant', async () => {
    const issuer = makeIssuer({
      RBAC_TOKEN_CLAIMS_ENABLED: 'true',
      PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true',
    });

    await issuer.generateTokens({ user, clientId: 'dcr_x', scope: 'openid brain:read' });

    expect(accessClaims().org).toBe(expectedCompanyId);
    expect(accessClaims().org_id).toBe('org-1');
    expect(accessClaims().roles).toContain('owner');
    // Owner membership, not just an organisation row.
    expect(prisma.membership.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.membership.upsert.mock.calls[0]![0].create).toMatchObject({
      userId: 'u1',
      role: 'owner',
      status: 'active',
    });
  });

  it.each([
    ['an account with no e-mail (wallet, Telegram)', { email: null, emailVerified: false }],
    ['an account whose e-mail is not verified', { email: 'a@b.com', emailVerified: false }],
    ['an account that cannot be read', null],
  ])('gives no workspace to %s', async (_name, row) => {
    const issuer = makeIssuer({
      RBAC_TOKEN_CLAIMS_ENABLED: 'true',
      PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true',
    });
    prisma.user.findUnique.mockResolvedValue(row);

    await issuer.generateTokens({
      user,
      clientId: 'dcr_x',
      scope: 'openid brain:read brain:write',
    });

    expect(accessClaims().org).toBeUndefined();
    expect(prisma.organization.upsert).not.toHaveBeenCalled();
    expect(prisma.membership.upsert).not.toHaveBeenCalled();
  });

  describe('a verified disposable-mail address is not a proven contact', () => {
    const on = {
      RBAC_TOKEN_CLAIMS_ENABLED: 'true',
      PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true',
    };
    const ask = { user, clientId: 'dcr_x', scope: 'openid brain:read brain:write' };

    it.each([
      ['on the bundled list', {}, 'a@mailinator.com'],
      ['on a subdomain of it', {}, 'a@x.mailinator.com'],
      ['on a domain the operator added', { SIGNUP_BLOCKED_EMAIL_DOMAINS: 'throwaway.test' }, 'a@throwaway.test'],
    ])('gives no workspace to an address %s', async (_name, lists, email) => {
      const issuer = makeIssuer({ ...on, ...lists });
      prisma.user.findUnique.mockResolvedValue({ email, emailVerified: true });

      await issuer.generateTokens(ask);

      expect(accessClaims().org).toBeUndefined();
      expect(accessClaims().scope).toBe('openid');
      expect(prisma.organization.upsert).not.toHaveBeenCalled();
      expect(prisma.membership.upsert).not.toHaveBeenCalled();
    });

    it('an allow-list entry wins', async () => {
      const issuer = makeIssuer({ ...on, SIGNUP_ALLOWED_EMAIL_DOMAINS: 'mailinator.com' });
      prisma.user.findUnique.mockResolvedValue({ email: 'a@mailinator.com', emailVerified: true });

      await issuer.generateTokens(ask);

      expect(accessClaims().org).toBe(expectedCompanyId);
      expect(prisma.membership.upsert).toHaveBeenCalledTimes(1);
    });
  });

  it('fails closed when the contact check errors', async () => {
    const issuer = makeIssuer({
      RBAC_TOKEN_CLAIMS_ENABLED: 'true',
      PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true',
    });
    prisma.user.findUnique.mockRejectedValue(new Error('db down'));

    await issuer.generateTokens({ user, clientId: 'inite-rent', scope: 'openid' });

    expect(accessClaims().org).toBeUndefined();
    expect(prisma.organization.upsert).not.toHaveBeenCalled();
  });

  it('the operator can turn the contact rule off', async () => {
    const issuer = makeIssuer({
      RBAC_TOKEN_CLAIMS_ENABLED: 'true',
      PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true',
      PERSONAL_WORKSPACE_REQUIRES_VERIFIED_EMAIL: 'false',
    });
    prisma.user.findUnique.mockResolvedValue({ email: null, emailVerified: false });

    await issuer.generateTokens({ user, clientId: 'dcr_x', scope: 'openid brain:read' });

    expect(accessClaims().org).toBe(expectedCompanyId);
  });

  it('stays off unless the operator turns it on', async () => {
    const issuer = makeIssuer({ RBAC_TOKEN_CLAIMS_ENABLED: 'true' });

    await issuer.generateTokens({ user, clientId: 'dcr_x', scope: 'openid brain:read' });

    expect(accessClaims().org).toBeUndefined();
    expect(prisma.organization.upsert).not.toHaveBeenCalled();
  });

  it('does not provision for another vertical asking for its own scopes', async () => {
    const issuer = makeIssuer({
      RBAC_TOKEN_CLAIMS_ENABLED: 'true',
      PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true',
    });

    await issuer.generateTokens({ user, clientId: 'club_app', scope: 'openid profile email' });

    expect(accessClaims().org).toBeUndefined();
    expect(prisma.organization.upsert).not.toHaveBeenCalled();
  });

  it('gives a product customer with no organisation one, so checkout has a subscriber', async () => {
    const issuer = makeIssuer({
      RBAC_TOKEN_CLAIMS_ENABLED: 'true',
      PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true',
    });

    // A rent sign-in asks for plain OIDC scopes; the client is what qualifies it.
    await issuer.generateTokens({ user, clientId: 'inite-rent', scope: 'openid profile email' });

    expect(accessClaims().org_id).toBe('org-1');
    expect(accessClaims().org_role).toBe('owner');
  });

  it('follows the operator list over the default', async () => {
    const issuer = makeIssuer({
      RBAC_TOKEN_CLAIMS_ENABLED: 'true',
      PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true',
      PERSONAL_WORKSPACE_CLIENTS: 'inite-shop',
    });

    await issuer.generateTokens({ user, clientId: 'inite-rent', scope: 'openid profile email' });

    expect(accessClaims().org).toBeUndefined();
    expect(prisma.organization.upsert).not.toHaveBeenCalled();
  });

  it('does not provision for a listed client while the flag is off', async () => {
    const issuer = makeIssuer({ RBAC_TOKEN_CLAIMS_ENABLED: 'true' });

    await issuer.generateTokens({ user, clientId: 'inite-rent', scope: 'openid profile email' });

    expect(accessClaims().org).toBeUndefined();
    expect(prisma.organization.upsert).not.toHaveBeenCalled();
  });

  it('never fails the login when the workspace cannot be created', async () => {
    const issuer = makeIssuer({
      RBAC_TOKEN_CLAIMS_ENABLED: 'true',
      PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true',
    });
    prisma.organization.upsert.mockRejectedValue(new Error('database is down'));

    await expect(
      issuer.generateTokens({ user, clientId: 'dcr_x', scope: 'openid brain:read' }),
    ).resolves.toBeDefined();
    // Degrades to the pre-flag behaviour: a token with no org claim.
    expect(accessClaims().org).toBeUndefined();
  });

  it('leaves a user who already has a membership alone', async () => {
    const issuer = makeIssuer({
      RBAC_TOKEN_CLAIMS_ENABLED: 'true',
      PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true',
    });
    prisma.membership.findMany.mockResolvedValue([
      {
        organizationId: 'org-real',
        role: 'member',
        organization: { companyId: 'acme' },
      },
    ]);

    await issuer.generateTokens({ user, clientId: 'dcr_x', scope: 'openid brain:read' });

    expect(accessClaims().org).toBe('acme');
    expect(prisma.organization.upsert).not.toHaveBeenCalled();
  });
});
