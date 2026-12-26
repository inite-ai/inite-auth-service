import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import type { User } from '@prisma/client';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { PersonalWorkspaceService } from '../personal-workspace.service';
import { ConsentService } from '../consent.service';
import { PrismaService } from '../../prisma/prisma.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import type { OAuthAuditService } from '../../audit/oauth-audit.service';
import {
  DEFAULT_SCOPES_WITHOUT_ORGANISATION,
  entitledScope,
  exchangeableWithoutOrganisation,
  organisationBoundScopes,
  scopesWithoutOrganisation,
} from '../scope-entitlement';

/**
 * A product scope is used inside an organisation. A client's allow-list says
 * what the client may ask for, not who is asking: a person's token carries a
 * product scope only when it also names an organisation (an active
 * membership, a personal workspace included). Without one the scope is left
 * out, the sign-in completes, and neither a refresh, an exchange nor the
 * consent record brings it back.
 */
const ASKED = 'openid profile email offline_access brain:read brain:write fund:read fund:write wallet:pay billing:account';
const IDENTITY = 'openid profile email offline_access wallet:pay billing:account';
const PRODUCT = ['brain:read', 'brain:write', 'fund:read', 'fund:write'];

const ON = { RBAC_TOKEN_CLAIMS_ENABLED: 'true', PERSONAL_WORKSPACE_PROVISIONING_ENABLED: 'true' };

const account = (over: Partial<User> = {}) =>
  ({ id: 'u1', did: 'did:key:zU1', email: null, emailVerified: false, metadata: null, ...over }) as unknown as User;

const membership = (role = 'member') => ({
  organizationId: 'org-1',
  role,
  organization: { id: 'org-1', companyId: 'co_acme', slug: 'acme', metadata: null },
});

interface World {
  env?: Record<string, string>;
  memberships?: unknown[];
  /** What the account row says about its address (the workspace rule reads it). */
  contact?: { email: string | null; emailVerified: boolean } | null;
}

function world(w: World = {}) {
  const env = w.env ?? ON;
  const signed: Array<Record<string, unknown>> = [];
  const stored: Array<{ scope: string }> = [];
  const audited: Array<{ event: string; scopes?: string[]; success: boolean }> = [];
  const memberships = [...(w.memberships ?? [])];
  const prisma = {
    oAuthClient: { findUnique: jest.fn().mockResolvedValue({ clientId: 'inite-cli', companyId: null }) },
    refreshToken: {
      create: jest.fn().mockImplementation(({ data }: { data: { scope: string } }) => (stored.push(data), data)),
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    membership: {
      findMany: jest.fn().mockImplementation(async () => memberships),
      count: jest.fn().mockImplementation(async () => memberships.length),
      upsert: jest.fn().mockResolvedValue({}),
    },
    organization: {
      upsert: jest.fn().mockImplementation(async ({ create }: { create: { companyId: string; slug: string } }) => ({
        id: 'org-personal',
        companyId: create.companyId,
        slug: create.slug,
      })),
    },
    user: { findUnique: jest.fn().mockResolvedValue(w.contact ?? null) },
    oAuthConsent: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  const jwt = { sign: (p: Record<string, unknown>) => (signed.push(p), 'jwt') } as unknown as JwtService;
  const config = {
    get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')),
  } as unknown as ConfigService;
  const settings = fakeSettings(env);
  const workspaces = new PersonalWorkspaceService(prisma as unknown as PrismaService, settings);
  const audit = {
    record: async (e: { event: string; scopes?: string[]; success: boolean }) => void audited.push(e),
  } as unknown as OAuthAuditService;
  const issuer = new OAuthTokenIssuerService(
    prisma as unknown as PrismaService,
    jwt,
    config,
    settings,
    undefined,
    workspaces,
    undefined,
    audit,
  );
  const consent = new ConsentService(prisma as unknown as PrismaService, settings, workspaces);
  return { issuer, consent, prisma, signed, stored, audited };
}

const issue = (w: ReturnType<typeof world>, user: User, scope = ASKED, clientId = 'inite-cli') =>
  w.issuer.generateTokens({ user, clientId, scope });

describe('product scopes need an organisation', () => {
  describe('the rule itself', () => {
    const settings = fakeSettings(ON);

    it('by default only identity, wallet and billing-account scopes need none', () => {
      expect(DEFAULT_SCOPES_WITHOUT_ORGANISATION.split(',').sort()).toEqual(
        ['billing:account', 'email', 'offline_access', 'openid', 'profile', 'telegram', 'wallet:pay'].sort(),
      );
      expect(organisationBoundScopes(ASKED, scopesWithoutOrganisation(settings))).toEqual(PRODUCT);
    });

    it('drops product scopes without an organisation, keeps the order of the rest, adds nothing', () => {
      expect(entitledScope(settings, ASKED, false)).toEqual({ scope: IDENTITY, dropped: PRODUCT });
      expect(entitledScope(settings, ASKED, true)).toEqual({ scope: ASKED, dropped: [] });
    });

    it('the list of scopes that need no organisation is a setting', () => {
      const wider = fakeSettings({ ...ON, SCOPES_WITHOUT_ORGANISATION: 'openid, fund:read' });
      expect(entitledScope(wider, 'openid profile fund:read fund:write', false).scope).toBe('openid fund:read');
    });

    it('scopes with a rule of their own are left to it', () => {
      expect(entitledScope(settings, 'openid admin scim:read', false)).toEqual({
        scope: 'openid admin scim:read',
        dropped: [],
      });
    });
  });

  describe('at the token issuer', () => {
    it('an account with no organisation gets the sign-in without product scopes: token, response and refresh token agree', async () => {
      const w = world();
      const tokens = await issue(w, account());
      expect(w.signed[0]!.org).toBeUndefined();
      expect(w.signed[0]!.scope).toBe(IDENTITY);
      expect(tokens.scope).toBe(IDENTITY);
      expect(w.stored[0]!.scope).toBe(IDENTITY);
      expect(w.prisma.organization.upsert).not.toHaveBeenCalled();
    });

    it('says what was left out as a security event, with no address in it', async () => {
      const w = world();
      await issue(w, account({ email: 'someone@example.test' }));
      expect(w.audited).toEqual([
        expect.objectContaining({
          event: 'token.scopes_withheld.no_organisation',
          scopes: PRODUCT,
          success: false,
        }),
      ]);
      expect(JSON.stringify(w.audited)).not.toContain('example.test');
    });

    it('an unverified address earns no workspace, so no product scope either', async () => {
      const w = world({ contact: { email: 'a@example.test', emailVerified: false } });
      await issue(w, account({ email: 'a@example.test' }));
      expect(w.signed[0]!.scope).toBe(IDENTITY);
    });

    it('a refresh cannot bring a dropped scope back, even from a refresh token issued before the rule', async () => {
      const w = world();
      w.prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt1',
        clientId: 'inite-cli',
        userId: 'u1',
        scope: ASKED,
        revoked: false,
        expiresAt: new Date(Date.now() + 60_000),
        amr: [],
        authorizationDetails: null,
        resource: null,
        user: account(),
      });
      const rotated = await w.issuer.refreshAccessToken('raw-refresh-token', 'inite-cli');
      expect(rotated.scope).toBe(IDENTITY);
      expect(w.signed[0]!.scope).toBe(IDENTITY);
      // What the next rotation starts from no longer names them.
      expect(w.stored[0]!.scope).toBe(IDENTITY);
    });

    it('a customer with a verified address gets a personal workspace first and keeps the scopes', async () => {
      const w = world({ contact: { email: 'a@example.test', emailVerified: true } });
      const tokens = await issue(w, account({ email: 'a@example.test', emailVerified: true }));
      expect(w.prisma.organization.upsert).toHaveBeenCalledTimes(1);
      expect(w.signed[0]).toMatchObject({ org_id: 'org-personal', org_role: 'owner', scope: ASKED });
      expect(tokens.scope).toBe(ASKED);
      expect(w.audited).toEqual([]);
    });

    it('the workspace comes for any product scope, not only a brain one', async () => {
      const w = world({ contact: { email: 'a@example.test', emailVerified: true } });
      await issue(w, account({ email: 'a@example.test', emailVerified: true }), 'openid fund:read');
      expect(w.signed[0]).toMatchObject({ org_id: 'org-personal', scope: 'openid fund:read' });
    });

    it('an identity-only sign-in creates no workspace', async () => {
      const w = world({ contact: { email: 'a@example.test', emailVerified: true } });
      await issue(w, account({ email: 'a@example.test', emailVerified: true }), 'openid profile wallet:pay');
      expect(w.prisma.organization.upsert).not.toHaveBeenCalled();
      expect(w.signed[0]!.scope).toBe('openid profile wallet:pay');
    });

    it('a member of an organisation is unchanged', async () => {
      const w = world({ memberships: [membership()] });
      await issue(w, account());
      expect(w.signed[0]).toMatchObject({ org: 'co_acme', org_role: 'member', scope: ASKED });
      expect(w.audited).toEqual([]);
    });

    it('off, a scope depends on the client alone, as before', async () => {
      const w = world({ env: { ...ON, PRODUCT_SCOPES_REQUIRE_ORGANISATION: 'false' } });
      await issue(w, account(), 'openid fund:read');
      expect(w.signed[0]!.scope).toBe('openid fund:read');
    });

    it('does not apply while no token names an organisation (RBAC claims off)', async () => {
      const w = world({ env: {} });
      await issue(w, account());
      expect(w.signed[0]!.scope).toBe(ASKED);
    });
  });

  describe('token exchange', () => {
    const settings = fakeSettings(ON);
    const scopes = ['openid', 'brain:read', 'fund:write'];

    it("a person's token that names no organisation passes no product scope on", () => {
      expect(exchangeableWithoutOrganisation(settings, { userId: 'u1' }, scopes)).toEqual(['openid']);
    });

    it("a person's token that names one passes them on", () => {
      expect(exchangeableWithoutOrganisation(settings, { userId: 'u1', org: 'co_acme' }, scopes)).toEqual(scopes);
    });

    it('a machine token is left as it is', () => {
      expect(exchangeableWithoutOrganisation(settings, { client_id: 'svc' }, scopes)).toEqual(scopes);
    });
  });

  describe('the consent record', () => {
    const recorded = (w: ReturnType<typeof world>) =>
      (w.prisma.oAuthConsent.upsert.mock.calls[0]![0] as { create: { scopes: string[] } }).create.scopes;

    it('does not say more than a token for this person can carry', async () => {
      const w = world();
      await w.consent.record({ userId: 'u1', clientId: 'dcr_abc', scope: ASKED });
      expect(recorded(w)).toEqual(IDENTITY.split(' '));
    });

    it('keeps everything for a member, and for a customer whose sign-in ends in a workspace', async () => {
      const member = world({ memberships: [membership()] });
      await member.consent.record({ userId: 'u1', clientId: 'dcr_abc', scope: ASKED });
      expect(recorded(member)).toEqual(ASKED.split(' '));

      const customer = world({ contact: { email: 'a@example.test', emailVerified: true } });
      await customer.consent.record({ userId: 'u1', clientId: 'dcr_abc', scope: ASKED });
      expect(recorded(customer)).toEqual(ASKED.split(' '));
      // Asking is not creating: the workspace is made when the token is.
      expect(customer.prisma.organization.upsert).not.toHaveBeenCalled();
    });
  });
});
