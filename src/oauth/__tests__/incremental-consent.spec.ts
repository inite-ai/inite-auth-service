import type { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { insufficientScope } from '../../auth/insufficient-scope';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { FieldCrypto } from '../../common/field-crypto';
import { requestContext } from '../../common/request-context';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { StorefrontOrgsGuard } from '../../customer-lane/storefront-orgs.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { ConsentService } from '../consent.service';
import { ConsentTicketService } from '../consent-ticket.service';
import { OAuthConsentController } from '../oauth-consent.controller';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { StepUpService } from '../step-up.service';
import { fakeStore, fixtureUser } from './refresh-store.fixture';
import { freshnessInMemory } from './auth-freshness.fixture';

/**
 * Step-up authorization (MCP authorization 2026-07-28, "Scope Challenge
 * Handling"): a client that needs more asks again with the union of what it
 * had and what the challenge named. On the authorization-server side that
 * means: only the scopes not approved before are put to the person, the
 * approval is added to the earlier one, and a refresh token never carries
 * more than the authorization it came from.
 */

const REDIRECT = 'https://app.example/callback';
const CLIENT = {
  clientId: 'partner-app',
  name: 'Partner App',
  firstParty: false,
  isPublic: false,
  allowedScopes: ['openid', 'profile', 'email', 'offline_access', 'brain:read', 'brain:write'],
  redirectUris: [REDIRECT],
  logoUrl: null,
  privacyPolicyUrl: null,
  termsOfServiceUrl: null,
};

/** A consent table of one row that remembers what was upserted. */
function consentTable() {
  let scopes: string[] | null = null;
  return {
    scopes: () => scopes,
    oAuthConsent: {
      findUnique: jest.fn(async () => (scopes ? { scopes } : null)),
      upsert: jest.fn(async ({ update }: { update: { scopes: string[] } }) => {
        scopes = update.scopes;
      }),
    },
  };
}

function setup() {
  const table = consentTable();
  const prisma = {
    user: { findUnique: jest.fn(async () => ({ id: 'u1', emailVerified: true })) },
    oAuthClient: { findUnique: jest.fn(async () => CLIENT) },
    oAuthConsent: table.oAuthConsent,
  };
  const store = new Map<string, string>();
  const redis = {
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    getDel: jest.fn(async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    }),
  };
  const oauth = {
    customerLaneOrg: jest.fn(async () => null),
    normalizeScope: jest.fn((scope: string) => scope),
    createAuthorizationCode: jest.fn(async () => 'the-code'),
  };
  const registry = {
    validateClient: jest.fn(async () => CLIENT),
    validateRedirectUri: jest.fn(() => true),
    validateGrantType: jest.fn(),
  };
  const consent = new ConsentService(prisma as never);
  const controller = new OAuthConsentController(
    oauth as never,
    registry as never,
    consent,
    new ConsentTicketService(redis as never),
    new StepUpService(),
    freshnessInMemory().freshness,
  );
  return { controller, consent, table, oauth };
}

const browser = () =>
  ({ sessionID: 's1', session: { userId: 'u1', amr: ['pwd'] }, user: { userId: 'u1' } }) as unknown as Request;
const ask = (scope: string) => ({
  clientId: CLIENT.clientId,
  redirectUri: REDIRECT,
  scope,
  state: 'st',
  codeChallenge: 'challenge',
  codeChallengeMethod: 'S256',
});
const question = (scope: string) => ({ userId: 'u1', clientId: CLIENT.clientId, scope });

describe('what is left to ask (ConsentService.pending)', () => {
  it('a first request: everything is new', async () => {
    const { consent } = setup();
    await expect(consent.pending(question('openid brain:read'))).resolves.toEqual({
      required: true,
      newScopes: ['openid', 'brain:read'],
      approvedScopes: [],
    });
  });

  it('a later request for more: only the scopes not approved before are new', async () => {
    const { consent } = setup();
    await consent.record({ userId: 'u1', clientId: CLIENT.clientId, scope: 'openid brain:read' });
    await expect(consent.pending(question('openid brain:read brain:write'))).resolves.toEqual({
      required: true,
      newScopes: ['brain:write'],
      approvedScopes: ['openid', 'brain:read'],
    });
  });

  it('the same or a narrower request: nothing to ask', async () => {
    const { consent } = setup();
    await consent.record({ userId: 'u1', clientId: CLIENT.clientId, scope: 'openid brain:read' });
    await expect(consent.pending(question('openid brain:read'))).resolves.toMatchObject({ required: false, newScopes: [] });
    await expect(consent.pending(question('brain:read'))).resolves.toMatchObject({ required: false, newScopes: [] });
    await expect(consent.isRequired(question('brain:read'))).resolves.toBe(false);
  });

  it('approvals add up: a narrower approval later does not forget the earlier one', async () => {
    const { consent, table } = setup();
    await consent.record({ userId: 'u1', clientId: CLIENT.clientId, scope: 'openid brain:read' });
    await consent.record({ userId: 'u1', clientId: CLIENT.clientId, scope: 'brain:write' });
    expect(table.scopes()).toEqual(['openid', 'brain:read', 'brain:write']);
    await expect(consent.isRequired(question('openid brain:read brain:write'))).resolves.toBe(false);
  });

  it('RFC 9396 details are always asked, with no scope reported as new when all were approved', async () => {
    const { consent } = setup();
    await consent.record({ userId: 'u1', clientId: CLIENT.clientId, scope: 'openid' });
    await expect(
      consent.pending({ ...question('openid'), authorizationDetails: [{ type: 'x' }] }),
    ).resolves.toEqual({ required: true, newScopes: [], approvedScopes: ['openid'] });
  });
});

describe('a step-up through the consent screen', () => {
  it('asks only about the new scope, issues the code for the whole request, and remembers the union', async () => {
    const { controller, table, oauth } = setup();

    const first = await controller.request(browser(), ask('openid brain:read') as never);
    expect(first).toMatchObject({ required: true, scope: 'openid brain:read', new_scope: 'openid brain:read', approved_scope: '' });
    await controller.decision(browser(), { ticket: (first as { ticket: string }).ticket, decision: 'approve' } as never);
    expect(table.scopes()).toEqual(['openid', 'brain:read']);

    // The client was challenged for brain:write and asks for the union.
    const stepUp = await controller.request(browser(), ask('openid brain:read brain:write') as never);
    expect(stepUp).toMatchObject({
      required: true,
      scope: 'openid brain:read brain:write',
      new_scope: 'brain:write',
      approved_scope: 'openid brain:read',
    });
    await controller.decision(browser(), { ticket: (stepUp as { ticket: string }).ticket, decision: 'approve' } as never);
    expect(oauth.createAuthorizationCode).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: 'openid brain:read brain:write' }),
    );
    expect(table.scopes()).toEqual(['openid', 'brain:read', 'brain:write']);

    // The union again: nothing to ask, straight back with a code.
    await expect(controller.request(browser(), ask('openid brain:read brain:write') as never)).resolves.toMatchObject({
      required: false,
    });
  });

  it('a refused step-up leaves the earlier approval as it was', async () => {
    const { controller, table } = setup();
    const first = await controller.request(browser(), ask('openid brain:read') as never);
    await controller.decision(browser(), { ticket: (first as { ticket: string }).ticket, decision: 'approve' } as never);
    const stepUp = await controller.request(browser(), ask('openid brain:read brain:write') as never);
    const answer = await controller.decision(browser(), { ticket: (stepUp as { ticket: string }).ticket, decision: 'deny' } as never);
    expect(answer.redirect_to).toContain('error=access_denied');
    expect(table.scopes()).toEqual(['openid', 'brain:read']);
  });
});

describe('a refresh token never widens', () => {
  it('keeps the scope of its own authorization, whatever the client may hold or the person approved since', async () => {
    const store = fakeStore();
    const jwt = new JwtService({ secret: 'test-only-signing-secret-of-32-chars!' });
    const config = {
      get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')),
    } as unknown as ConfigService;
    const issuer = new OAuthTokenIssuerService(
      store as unknown as PrismaService,
      jwt,
      config,
      fakeSettings({}),
      undefined,
      undefined,
      undefined,
      { record: jest.fn() } as unknown as OAuthAuditService,
      FieldCrypto.fromEnv(null),
    );
    const device = { requestId: 'r', ip: '198.51.100.7', userAgent: 'cli/1.0' };
    const client = { clientId: 'partner-app', allowedScopes: CLIENT.allowedScopes, isPublic: false };

    const first = await requestContext.run(device, () =>
      issuer.generateTokens({ user: fixtureUser, clientId: 'partner-app', scope: 'openid offline_access' }),
    );
    // A step-up authorization later issues its own, wider family.
    const wider = await requestContext.run(device, () =>
      issuer.generateTokens({ user: fixtureUser, clientId: 'partner-app', scope: 'openid offline_access brain:write' }),
    );

    const refreshed = await requestContext.run(device, () =>
      issuer.refreshAccessToken(first.refreshToken, 'partner-app', client as never),
    );
    expect(refreshed.scope).toBe('openid offline_access');
    expect((jwt.decode(refreshed.accessToken) as { scope: string }).scope).toBe('openid offline_access');

    const refreshedWider = await requestContext.run(device, () =>
      issuer.refreshAccessToken(wider.refreshToken, 'partner-app', client as never),
    );
    expect(refreshedWider.scope).toBe('openid offline_access brain:write');
  });
});

describe('the insufficient_scope challenge of this server’s own routes', () => {
  const response = () => ({ setHeader: jest.fn() });
  const contextOf = (req: unknown, res: unknown) =>
    ({ switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) }) as unknown as ExecutionContext;

  it('is a 403 with the scopes needed and the resource metadata location (RFC 6750 §3.1, RFC 9728 §5.1)', () => {
    const res = response();
    const error = insufficientScope(contextOf({}, res), 'customer-lane:orgs', 'customer-lane:orgs scope required');
    expect(error.getStatus()).toBe(403);
    expect(error.getResponse()).toMatchObject({ error: 'insufficient_scope', scope: 'customer-lane:orgs' });
    const [name, value] = res.setHeader.mock.calls[0] as [string, string];
    expect(name).toBe('WWW-Authenticate');
    expect(value).toMatch(
      /^Bearer error="insufficient_scope", scope="customer-lane:orgs", resource_metadata="https?:\/\/[^"]+\/\.well-known\/oauth-protected-resource"$/,
    );
  });

  it('a machine route sends it when the token lacks the scope', async () => {
    jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockResolvedValue(true as never);
    const res = response();
    const req = { user: { kind: 'machine', scope: new Set(['openid']) }, headers: { authorization: 'Bearer a.b.c' } };
    const guard = new StorefrontOrgsGuard({ oAuthClient: { findUnique: jest.fn() } } as unknown as PrismaService);
    await expect(guard.canActivate(contextOf(req, res))).rejects.toMatchObject({
      response: { error: 'insufficient_scope', scope: 'customer-lane:orgs' },
    });
    expect(res.setHeader).toHaveBeenCalledWith('WWW-Authenticate', expect.stringContaining('scope="customer-lane:orgs"'));
    jest.restoreAllMocks();
  });
});
