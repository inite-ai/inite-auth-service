import * as crypto from 'crypto';
import { JwtService } from '@nestjs/jwt';
import type { ConfigService } from '@nestjs/config';
import type { OAuthClient, User } from '@prisma/client';
import { AuthService } from '../../auth/auth.service';
import { AgentsService } from '../../oauth/agents.service';
import { BackchannelLogoutService } from '../../oauth/backchannel-logout.service';
import { DemoGrantService } from '../../oauth/demo-grant.service';
import { OAuthM2mService } from '../../oauth/oauth-m2m.service';
import { OAuthTokenIssuerService } from '../../oauth/oauth-token-issuer.service';
import { SetBuilderService } from '../../ssf/set-builder.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import {
  DEMO_ORG_COMPANY_ID,
  DEMO_ORG_ID,
  DEMO_ORG_SLUG,
  DEMO_PERSONAS,
} from '../../organizations/demo-tenant';

/**
 * The world the claim contract is checked in (token-claims.contract.spec.ts):
 * a fixed clock, a throwaway signing key made for this run, a handful of
 * clients and accounts, and the real services that issue tokens, built the
 * way the unit suite builds them (constructors, a Prisma stand-in).
 *
 * The JwtService options mirror the RS256 branch of the JwtModule
 * registration in src/app.module.ts: algorithm, issuer and key id.
 */

export const ISSUER = 'https://auth.example.test';
export const NOW = new Date('2026-01-15T12:00:00.000Z');
/** NOW in seconds: every token of a row is signed at this instant. */
export const IAT = 1768478400;
export const KID = 'auth-rs256-key-1';

// A key pair for this test run only; nothing else ever trusts it.
const KEYS = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

export const SELF_AGENT_ID = 'dcr_0123456789abcdef0123456789abcdef';
export const AGENT_ID = 'agent-7f3c';
export const DPOP_JKT = 'dpop-thumbprint-0001';
export const CERT_THUMBPRINT = 'cert-thumbprint-0001';
export const MCP_RESOURCE = 'https://estate.example.test/api/mcp';

const client = (over: Partial<OAuthClient> & { clientId: string }): OAuthClient =>
  ({
    firstParty: false,
    isPublic: false,
    tokenEndpointAuthMethod: 'client_secret_post',
    companyId: null,
    customClaims: null,
    customerLane: false,
    operatorClaims: false,
    machineOperator: false,
    allowedGrants: ['authorization_code', 'refresh_token'],
    allowedScopes: ['openid', 'profile', 'email', 'offline_access'],
    allowedAudiences: [],
    redirectUris: [],
    backchannelLogoutUri: null,
    jwks: null,
    active: true,
    ...over,
  }) as unknown as OAuthClient;

export const CLIENTS: Record<string, OAuthClient> = {
  /** A family product: first-party, confidential. */
  'inite-estate': client({
    clientId: 'inite-estate',
    firstParty: true,
    redirectUris: ['https://estate.example.test/callback'],
  }),
  /** A first-party client marked to carry an operator's power. */
  'inite-console': client({ clientId: 'inite-console', firstParty: true, operatorClaims: true }),
  /** A third party's application, with per-client vertical claims. */
  'acme-assistant': client({
    clientId: 'acme-assistant',
    customClaims: { policy: ['strict'], packs: ['base'], ignored: ['x'] } as never,
    backchannelLogoutUri: 'https://assistant.example.test/oidc/logout',
  }),
  /** A provisioned machine client of one tenant. */
  'svc-sync': client({
    clientId: 'svc-sync',
    companyId: 'co_acme',
    allowedGrants: ['client_credentials'],
    allowedScopes: ['brain:read', 'brain:write'],
    allowedAudiences: ['brain', 'https://brain.example.test'],
    customClaims: { policy: ['tenant-default'] } as never,
  }),
  /** A provisioned machine client of no tenant and no audience list. */
  'svc-plain': client({
    clientId: 'svc-plain',
    firstParty: true,
    allowedGrants: ['client_credentials'],
    allowedScopes: ['billing:read'],
  }),
  /** An agent that registered itself with its own key. */
  [SELF_AGENT_ID]: client({
    clientId: SELF_AGENT_ID,
    tokenEndpointAuthMethod: 'private_key_jwt',
    allowedGrants: ['client_credentials'],
    allowedScopes: ['openid', 'wallet:pay', 'billing:account', 'brain:read'],
    jwks: { keys: [{ kty: 'OKP', crv: 'Ed25519', x: 'dummy-public-key' }] } as never,
  }),
};

const user = (over: Partial<User> & { id: string }): User =>
  ({
    did: `did:key:z6Mk-${over.id}`,
    email: `${over.id}@example.test`,
    emailVerified: true,
    name: 'Pat Person',
    avatarUrl: 'https://cdn.example.test/pat.png',
    passwordHash: null,
    metadata: { roles: ['user'] },
    disabledAt: null,
    ...over,
  }) as unknown as User;

export const USERS = {
  person: user({ id: 'person' }),
  /** A wallet sign-up: no address, no name, no picture. */
  wallet: user({ id: 'wallet', email: null, emailVerified: false, name: null, avatarUrl: null, metadata: null }),
  /** INITE's own operator (users.metadata, never a membership). */
  operator: user({ id: 'operator', name: 'Olga Operator', metadata: { isSuperadmin: true, roles: ['superadmin', 'user'] } }),
};

export const ACME_MEMBERSHIP = {
  id: 'm-1',
  role: 'admin',
  status: 'active',
  createdAt: new Date('2025-06-01T00:00:00.000Z'),
  organizationId: 'org-acme-0001',
  organization: { id: 'org-acme-0001', companyId: 'co_acme', slug: 'acme', metadata: {} },
};

const demoPersonaRow = (email: string) => {
  const persona = DEMO_PERSONAS.find((p) => p.email === email);
  if (!persona) return null;
  const org = { id: DEMO_ORG_ID, companyId: DEMO_ORG_COMPANY_ID, slug: DEMO_ORG_SLUG, metadata: { isDemo: true } };
  return {
    ...user({ id: `demo-${persona.key}` }),
    email: persona.email,
    emailVerified: false,
    name: persona.name,
    avatarUrl: null,
    metadata: { isDemo: true, persona: persona.key },
    memberships: [{ role: persona.orgRole, status: 'active', organizationId: DEMO_ORG_ID, organization: org }],
    _count: { passkeys: 0, oauthIdentities: 0, wallets: 0 },
  };
};

export interface WorldOptions {
  /** Runtime settings of this row, over the fixture's defaults. */
  settings?: Record<string, string>;
  /** The person's active memberships (read only while RBAC claims are on). */
  memberships?: unknown[];
  /** The person's Telegram identity, when they have one. */
  telegramId?: string;
  /** The refresh token `refreshAccessToken` finds. */
  storedRefreshToken?: Record<string, unknown>;
  /** Process configuration over the fixture's; `JWT_ISSUER: undefined` leaves it unset. */
  env?: Record<string, string | undefined>;
}

/** The body of every back-channel delivery made in this world. */
export const deliveries: Array<{ uri: string; logoutToken: string }> = [];

function prismaStandIn(opts: WorldOptions) {
  const prisma = {
    oAuthClient: {
      findUnique: jest.fn(({ where }: { where: { clientId: string } }) =>
        Promise.resolve(CLIENTS[where.clientId] ?? null),
      ),
      findMany: jest.fn(() => Promise.resolve([CLIENTS['acme-assistant']])),
    },
    membership: { findMany: jest.fn(() => Promise.resolve(opts.memberships ?? [])) },
    refreshToken: {
      create: jest.fn(({ data }: { data: unknown }) => Promise.resolve(data)),
      findUnique: jest.fn(() => Promise.resolve(opts.storedRefreshToken ?? null)),
      updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
    },
    agent: {
      findFirst: jest.fn(() => Promise.resolve({ id: AGENT_ID, lastUsedAt: NOW })),
      update: jest.fn(() => Promise.resolve({})),
    },
    oAuthIdentity: {
      findFirst: jest.fn(() =>
        Promise.resolve(opts.telegramId ? { providerSubject: opts.telegramId } : null),
      ),
    },
    user: {
      findUnique: jest.fn(({ where }: { where: { id?: string; email?: string } }) => {
        if (where.email) return Promise.resolve(demoPersonaRow(where.email));
        return Promise.resolve(Object.values(USERS).find((u) => u.id === where.id) ?? null);
      }),
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return prisma;
}

/** The services that issue tokens, over one Prisma stand-in and one key. */
export function world(opts: WorldOptions = {}) {
  const env: Record<string, string | undefined> = {
    JWT_ISSUER: ISSUER,
    JWT_PRIVATE_KEY: KEYS.privateKey,
    REFRESH_TOKEN_HMAC_SECRET: 'contract-spec-dummy-secret',
    ...opts.env,
  };
  const config = { get: (k: string, d?: string) => env[k] ?? d } as unknown as ConfigService;
  const issuer = env.JWT_ISSUER ?? 'http://localhost:3002';
  // The sign options src/app.module.ts registers for RS256.
  const jwt = new JwtService({
    privateKey: KEYS.privateKey,
    publicKey: KEYS.publicKey,
    signOptions: { algorithm: 'RS256', issuer, keyid: KID },
    verifyOptions: { algorithms: ['RS256'], issuer },
  });
  const settings = fakeSettings({
    RBAC_TOKEN_CLAIMS_ENABLED: 'false',
    OPERATOR_REQUIRES_PASSKEY: 'false',
    ...opts.settings,
  });
  const prisma = prismaStandIn(opts);
  const jwks = { isRs256Enabled: () => true, verificationKeyForToken: () => KEYS.publicKey };
  const none = {} as never;
  const agents = new AgentsService(prisma as never, config);

  return {
    prisma,
    auth: new AuthService(
      prisma as never, none, none, none, jwt, config, none, none, jwks as never, none, settings,
    ),
    issuer: new OAuthTokenIssuerService(
      prisma as never, jwt, config, settings, undefined, undefined, agents,
    ),
    m2m: new OAuthM2mService(jwt, config, jwks as never, settings, prisma as never),
    demo: new DemoGrantService(
      prisma as never,
      jwt,
      config,
      settings,
      { record: jest.fn(() => Promise.resolve()) } as never,
      { tokensIssued: { inc: jest.fn() }, tokenFailures: { inc: jest.fn() } } as never,
    ),
    logout: new BackchannelLogoutService(prisma as never, jwt, config),
    events: new SetBuilderService(config),
  };
}

export type World = ReturnType<typeof world>;

/** Header and claims of a compact JWS, in the order they were serialised. */
export function decode(token: string): { header: Record<string, unknown>; claims: Record<string, unknown> } {
  const [header, payload] = token.split('.');
  const read = (part: string | undefined) =>
    JSON.parse(Buffer.from(part ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
  return { header: read(header), claims: read(payload) };
}
