import { introspectedKind } from '../../oauth/introspection-decision';
import { safeFetch } from '../../common/safe-fetch';
import { CAEP_EVENTS } from '../../ssf/caep-event-types';
import { PASSKEY_AMR } from '../../auth/operator-assurance';
import { DEMO_ORG_COMPANY_ID, DEMO_ORG_ID, DEMO_ORG_SLUG } from '../../organizations/demo-tenant';
import { DEMO_SUBJECT_TOKEN_TYPE } from '../../oauth/demo-grant';
import { TOKEN_EXCHANGE_GRANT } from '../../oauth/token-support';
import type { GenerateTokensInput } from '../../oauth/oauth-token-issuer.service';
import {
  ACME_MEMBERSHIP,
  AGENT_ID,
  CERT_THUMBPRINT,
  CLIENTS,
  DPOP_JKT,
  IAT,
  ISSUER,
  KID,
  MCP_RESOURCE,
  NOW,
  SELF_AGENT_ID,
  USERS,
  decode,
  world,
  type World,
  type WorldOptions,
} from './token-claims.fixture';

// A logout token leaves through safeFetch; the stand-in keeps what was sent.
jest.mock('../../common/safe-fetch', () => ({ safeFetch: jest.fn() }));

/**
 * The claim contract of every token this server signs.
 *
 * One row per grant × principal × audience. A row drives the same public
 * entry point the HTTP layer calls (never a claim builder directly), decodes
 * what came out and compares, for a fixed clock and fixed inputs:
 *
 *   - the protected header, member by member and in order;
 *   - the claim names, in the order they are serialised;
 *   - every claim value.
 *
 * Names, order and values together are the signing input, so two builds that
 * pass the same table sign the same bytes for these inputs. The signature
 * itself is not compared (the key is made per run). The two random values a
 * token carries (`jti` of a logout and of a security event token) are checked
 * for their shape and then read as "<uuid>".
 *
 * A change to a row is a change to what clients and resource servers receive:
 * AGENTS.md ground rule 2 applies to it.
 */

type Kind = 'session' | 'access' | 'id' | 'client' | 'delegated' | 'demo' | 'logout' | 'event';

interface Row {
  kind: Kind;
  name: string;
  world?: WorldOptions;
  mint: (w: World) => Promise<string> | string;
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
}

const JWT_HEADER = { alg: 'RS256', typ: 'JWT', kid: KID };
const SET_HEADER = { alg: 'RS256', kid: KID, typ: 'secevent+jwt' };

/** The registered claims jsonwebtoken appends, in its order. */
const registered = (ttl: number, aud: string) => ({ iat: IAT, exp: IAT + ttl, aud, iss: ISSUER });

const PASSKEY_AT = new Date(NOW.getTime() - 5 * 60 * 1000);
const PASSKEY_AUTH_TIME = IAT - 300;
/** When the session behind a grant was authenticated: forty minutes before the token is signed. */
const SIGNED_IN_AT = new Date(NOW.getTime() - 40 * 60 * 1000);
const SIGNED_IN_AUTH_TIME = IAT - 2400;

const RBAC_ON = { RBAC_TOKEN_CLAIMS_ENABLED: 'true' };
const PASSKEY_RULE_ON = { OPERATOR_REQUIRES_PASSKEY: 'true', OPERATOR_TOKEN_TTL: '5m' };

const MCP_DETAIL = { type: 'inite_mcp_resource', locations: [MCP_RESOURCE], actions: ['search'] };
const PAYMENT_DETAIL = { type: 'payment_initiation', actions: ['initiate'] };

const person = USERS.person;
const operator = USERS.operator;

/** What a person's access token says about the person, in order. */
const personAccessIdentity = (clientId: string) => ({
  sub: person.did,
  client_id: clientId,
  userId: person.id,
  email: person.email,
  email_verified: true,
  name: person.name,
  picture: person.avatarUrl,
});

const personIdIdentity = {
  sub: person.did,
  email: person.email,
  email_verified: true,
  name: person.name,
  picture: person.avatarUrl,
};

/** The token request an authorization code ends in (OAuthService.exchangeCodeForTokens). */
function codeGrant(w: World, over: Partial<GenerateTokensInput> = {}) {
  return w.issuer.generateTokens({
    user: person,
    clientId: 'inite-estate',
    scope: 'openid profile email',
    tenant: null,
    nonce: undefined,
    audience: undefined,
    authnContext: { amr: ['pwd'], acr: undefined, passkeyAt: null },
    authorizationDetails: undefined,
    dpopJkt: undefined,
    ...over,
  });
}

/** The token request an approved device code ends in (TokenGrantService.grantDeviceCode). */
function deviceGrant(w: World, over: Partial<GenerateTokensInput> = {}) {
  return w.issuer.generateTokens({
    user: person,
    clientId: 'acme-assistant',
    scope: 'openid profile',
    dpopJkt: undefined,
    ...over,
  });
}

const storedRefreshToken = (over: Record<string, unknown> = {}) => ({
  id: 'rt-1',
  clientId: 'inite-estate',
  userId: person.id,
  user: person,
  scope: 'openid profile offline_access',
  revoked: false,
  expiresAt: new Date(NOW.getTime() + 24 * 3600 * 1000),
  createdAt: new Date(NOW.getTime() - 3600 * 1000),
  familyStartedAt: new Date(NOW.getTime() - 3600 * 1000),
  companyId: null,
  nonce: null,
  amr: ['pwd'],
  passkeyAuthAt: null,
  resource: null,
  dpopJkt: null,
  authorizationDetails: null,
  ...over,
});

const refresh = (w: World, clientId = 'inite-estate') =>
  w.issuer.refreshAccessToken('raw-refresh-token', clientId);

const machine = (w: World, clientId: string, over: Record<string, unknown> = {}) =>
  w.m2m.issueClientCredentialsToken({ client: CLIENTS[clientId]!, ...over });

const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';

async function exchange(
  w: World,
  input: { clientId: string; subjectToken: string; actorToken?: string; scope?: string; resource?: string },
) {
  const out = await w.m2m.exchangeToken({
    client: CLIENTS[input.clientId]!,
    subjectToken: input.subjectToken,
    subjectTokenType: ACCESS_TOKEN_TYPE,
    actorToken: input.actorToken,
    requestedScope: input.scope,
    resource: input.resource,
  });
  return out.accessToken;
}

async function demoToken(w: World, persona: string, clientId = 'inite-estate') {
  const out = await w.demo.issue({
    body: {
      grant_type: TOKEN_EXCHANGE_GRANT,
      client_id: clientId,
      subject_token_type: DEMO_SUBJECT_TOKEN_TYPE,
      subject_token: `demo:${persona}`,
    },
    client: CLIENTS[clientId]!,
    ctx: { ip: '192.0.2.7', userAgent: 'jest' },
  });
  return out.access_token;
}

async function logoutToken(w: World, opts: { userDid: string; sid?: string }) {
  const sent = (safeFetch as jest.Mock).mockReset().mockResolvedValue({ status: 204 });
  await w.logout.fanOut(opts);
  const body = (sent.mock.calls[0] as [string, { body: string }])[1].body;
  return new URLSearchParams(body).get('logout_token') ?? '';
}

async function eventToken(w: World, input: Parameters<World['events']['build']>[0]) {
  const out = await w.events.build(input);
  return out?.jwt ?? '';
}

const ROWS: Row[] = [
  // ── session: the first-party token of a sign-in ──────────────────────────
  {
    kind: 'session',
    name: 'password sign-in (the same call serves OTP, magic link, wallet and Telegram)',
    mint: (w) => w.auth.generateTokenForUser(person),
    header: JWT_HEADER,
    claims: {
      sub: person.did,
      userId: person.id,
      email: person.email,
      email_verified: true,
      name: person.name,
      aud: ISSUER,
      token_use: 'session',
      iat: IAT,
      exp: IAT + 3600,
      iss: ISSUER,
    },
  },
  {
    kind: 'session',
    name: 'passkey sign-in states amr and auth_time',
    mint: (w) => w.auth.generateTokenForUser(person, { amr: [PASSKEY_AMR], passkeyAt: PASSKEY_AT }),
    header: JWT_HEADER,
    claims: {
      sub: person.did,
      userId: person.id,
      email: person.email,
      email_verified: true,
      name: person.name,
      aud: ISSUER,
      token_use: 'session',
      amr: ['fido'],
      auth_time: PASSKEY_AUTH_TIME,
      iat: IAT,
      exp: IAT + 3600,
      iss: ISSUER,
    },
  },
  {
    kind: 'session',
    name: 'a session with a password and a later passkey step-up keeps both methods',
    mint: (w) => w.auth.generateTokenForUser(person, { amr: ['pwd'], passkeyAt: PASSKEY_AT }),
    header: JWT_HEADER,
    claims: {
      sub: person.did,
      userId: person.id,
      email: person.email,
      email_verified: true,
      name: person.name,
      aud: ISSUER,
      token_use: 'session',
      amr: ['pwd', 'fido'],
      auth_time: PASSKEY_AUTH_TIME,
      iat: IAT,
      exp: IAT + 3600,
      iss: ISSUER,
    },
  },
  {
    kind: 'session',
    name: 'wallet account with no address and no name',
    mint: (w) => w.auth.generateTokenForUser(USERS.wallet),
    header: JWT_HEADER,
    claims: {
      sub: USERS.wallet.did,
      userId: USERS.wallet.id,
      email: null,
      email_verified: false,
      name: null,
      aud: ISSUER,
      token_use: 'session',
      iat: IAT,
      exp: IAT + 3600,
      iss: ISSUER,
    },
  },
  {
    kind: 'session',
    name: 'operator account under the passkey rule: no role claim, a short life',
    world: { settings: PASSKEY_RULE_ON },
    mint: (w) => w.auth.generateTokenForUser(operator, { amr: [PASSKEY_AMR], passkeyAt: PASSKEY_AT }),
    header: JWT_HEADER,
    claims: {
      sub: operator.did,
      userId: operator.id,
      email: operator.email,
      email_verified: true,
      name: operator.name,
      aud: ISSUER,
      token_use: 'session',
      amr: ['fido'],
      auth_time: PASSKEY_AUTH_TIME,
      iat: IAT,
      exp: IAT + 300,
      iss: ISSUER,
    },
  },

  // ── access: a person's access token ─────────────────────────────────────
  {
    kind: 'access',
    name: 'authorization_code, first-party client, no resource, no organisation',
    mint: async (w) => (await codeGrant(w)).accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('inite-estate'),
      roles: ['user'],
      scope: 'openid profile email',
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'access',
    name: 'authorization_code with an RFC 8707 resource: aud is the resource',
    mint: async (w) => (await codeGrant(w, { audience: MCP_RESOURCE })).accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('inite-estate'),
      roles: ['user'],
      scope: 'openid profile email',
      ...registered(600, MCP_RESOURCE),
    },
  },
  {
    kind: 'access',
    name: 'authorization_code, third-party client: act names the agent, custom claims ride',
    mint: async (w) => (await codeGrant(w, { clientId: 'acme-assistant' })).accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('acme-assistant'),
      roles: ['user'],
      policy: ['strict'],
      packs: ['base'],
      act: { sub: `did:web:auth.example.test:agents:${AGENT_ID}`, client_id: 'acme-assistant' },
      scope: 'openid profile email',
      ...registered(600, 'acme-assistant'),
    },
  },
  {
    kind: 'access',
    name: 'authorization_code, third-party client, resource, RFC 9396 details and a DPoP key',
    mint: async (w) =>
      (
        await codeGrant(w, {
          clientId: 'acme-assistant',
          audience: MCP_RESOURCE,
          authorizationDetails: [MCP_DETAIL, PAYMENT_DETAIL],
          dpopJkt: DPOP_JKT,
        })
      ).accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('acme-assistant'),
      roles: ['user'],
      policy: ['strict'],
      packs: ['base'],
      act: { sub: `did:web:auth.example.test:agents:${AGENT_ID}`, client_id: 'acme-assistant' },
      authorization_details: [MCP_DETAIL, PAYMENT_DETAIL],
      cnf: { jkt: DPOP_JKT },
      scope: 'openid profile email',
      ...registered(600, MCP_RESOURCE),
    },
  },
  {
    kind: 'access',
    name: 'authorization_code with an organisation: org, org_id, org_slug, org_role',
    world: { settings: RBAC_ON, memberships: [ACME_MEMBERSHIP] },
    mint: async (w) => (await codeGrant(w)).accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('inite-estate'),
      roles: ['user'],
      org: 'co_acme',
      org_id: 'org-acme-0001',
      org_slug: 'acme',
      org_role: 'admin',
      scope: 'openid profile email',
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'access',
    name: 'authorization_code with RBAC claims on and no organisation',
    world: { settings: RBAC_ON },
    mint: async (w) => (await codeGrant(w)).accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('inite-estate'),
      roles: ['user'],
      scope: 'openid profile email',
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'access',
    name: 'operator account, client that carries operator power, passkey rule off',
    mint: async (w) => (await codeGrant(w, { user: operator, clientId: 'inite-console' })).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: operator.did,
      client_id: 'inite-console',
      userId: operator.id,
      email: operator.email,
      email_verified: true,
      name: operator.name,
      picture: operator.avatarUrl,
      roles: ['superadmin', 'user'],
      platform_role: 'superadmin',
      scope: 'openid profile email',
      ...registered(600, 'inite-console'),
    },
  },
  {
    kind: 'access',
    name: 'operator account with a fresh passkey under the rule: platform_role, amr, auth_time, short life',
    world: { settings: PASSKEY_RULE_ON },
    mint: async (w) =>
      (
        await codeGrant(w, {
          user: operator,
          clientId: 'inite-console',
          authnContext: { amr: [PASSKEY_AMR], acr: undefined, passkeyAt: PASSKEY_AT },
        })
      ).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: operator.did,
      client_id: 'inite-console',
      userId: operator.id,
      email: operator.email,
      email_verified: true,
      name: operator.name,
      picture: operator.avatarUrl,
      roles: ['superadmin', 'user'],
      platform_role: 'superadmin',
      amr: ['fido'],
      auth_time: PASSKEY_AUTH_TIME,
      scope: 'openid profile email',
      ...registered(300, 'inite-console'),
    },
  },
  {
    kind: 'access',
    name: 'operator account without a passkey under the rule: an ordinary user',
    world: { settings: PASSKEY_RULE_ON },
    mint: async (w) => (await codeGrant(w, { user: operator, clientId: 'inite-console' })).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: operator.did,
      client_id: 'inite-console',
      userId: operator.id,
      email: operator.email,
      email_verified: true,
      name: operator.name,
      picture: operator.avatarUrl,
      roles: ['user'],
      scope: 'openid profile email',
      ...registered(600, 'inite-console'),
    },
  },
  {
    kind: 'access',
    name: 'operator account at a client that does not carry operator power: an ordinary user',
    mint: async (w) => (await codeGrant(w, { user: operator })).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: operator.did,
      client_id: 'inite-estate',
      userId: operator.id,
      email: operator.email,
      email_verified: true,
      name: operator.name,
      picture: operator.avatarUrl,
      roles: ['user'],
      scope: 'openid profile email',
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'access',
    name: 'refresh_token grant: the stored scope, aud falls back to the client',
    world: { storedRefreshToken: storedRefreshToken() },
    mint: async (w) => (await refresh(w)).accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('inite-estate'),
      roles: ['user'],
      scope: 'openid profile offline_access',
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'access',
    name: 'refresh_token grant keeps the bound resource and the granted details',
    world: {
      storedRefreshToken: storedRefreshToken({
        clientId: 'acme-assistant',
        resource: MCP_RESOURCE,
        authorizationDetails: [MCP_DETAIL],
      }),
    },
    mint: async (w) => (await refresh(w, 'acme-assistant')).accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('acme-assistant'),
      roles: ['user'],
      policy: ['strict'],
      packs: ['base'],
      act: { sub: `did:web:auth.example.test:agents:${AGENT_ID}`, client_id: 'acme-assistant' },
      authorization_details: [MCP_DETAIL],
      scope: 'openid profile offline_access',
      ...registered(600, MCP_RESOURCE),
    },
  },
  {
    kind: 'access',
    name: 'device_code grant, third-party client, resource and a DPoP key',
    mint: async (w) => (await deviceGrant(w, { audience: MCP_RESOURCE, dpopJkt: DPOP_JKT })).accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('acme-assistant'),
      roles: ['user'],
      policy: ['strict'],
      packs: ['base'],
      act: { sub: `did:web:auth.example.test:agents:${AGENT_ID}`, client_id: 'acme-assistant' },
      cnf: { jkt: DPOP_JKT },
      scope: 'openid profile',
      ...registered(600, MCP_RESOURCE),
    },
  },
  {
    kind: 'access',
    name: 'device_code grant approved from a passkey session, no resource',
    mint: async (w) =>
      (await deviceGrant(w, { authnContext: { amr: [PASSKEY_AMR], passkeyAt: PASSKEY_AT } })).accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('acme-assistant'),
      roles: ['user'],
      policy: ['strict'],
      packs: ['base'],
      act: { sub: `did:web:auth.example.test:agents:${AGENT_ID}`, client_id: 'acme-assistant' },
      scope: 'openid profile',
      ...registered(600, 'acme-assistant'),
    },
  },

  // ── id: the ID token of the same grants ──────────────────────────────────
  {
    kind: 'id',
    name: 'authorization_code: nonce, amr and acr; no at_hash, sid or auth_time',
    mint: async (w) =>
      (
        await codeGrant(w, {
          nonce: 'n-0S6_WzA2Mj',
          authnContext: { amr: ['pwd', 'otp'], acr: 'urn:inite:acr:mfa', passkeyAt: null },
        })
      ).idToken,
    header: JWT_HEADER,
    claims: {
      ...personIdIdentity,
      roles: ['user'],
      nonce: 'n-0S6_WzA2Mj',
      amr: ['pwd', 'otp'],
      acr: 'urn:inite:acr:mfa',
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'id',
    name: 'authorization_code from a session whose sign-in time is known: auth_time after acr',
    mint: async (w) =>
      (
        await codeGrant(w, {
          nonce: 'n-0S6_WzA2Mj',
          authnContext: { amr: ['pwd', 'otp'], acr: 'urn:inite:acr:mfa', passkeyAt: null, authTime: SIGNED_IN_AT },
        })
      ).idToken,
    header: JWT_HEADER,
    claims: {
      ...personIdIdentity,
      roles: ['user'],
      nonce: 'n-0S6_WzA2Mj',
      amr: ['pwd', 'otp'],
      acr: 'urn:inite:acr:mfa',
      auth_time: SIGNED_IN_AUTH_TIME,
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'id',
    name: 'aud stays the client when the access token is bound to a resource',
    mint: async (w) => (await codeGrant(w, { audience: MCP_RESOURCE })).idToken,
    header: JWT_HEADER,
    claims: {
      ...personIdIdentity,
      roles: ['user'],
      amr: ['pwd'],
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'id',
    name: 'with an organisation and the telegram scope: tenant claims and telegram_id',
    world: { settings: RBAC_ON, memberships: [ACME_MEMBERSHIP], telegramId: '5550001234' },
    mint: async (w) => (await codeGrant(w, { scope: 'openid profile telegram' })).idToken,
    header: JWT_HEADER,
    claims: {
      ...personIdIdentity,
      roles: ['user'],
      org: 'co_acme',
      org_id: 'org-acme-0001',
      org_slug: 'acme',
      org_role: 'admin',
      telegram_id: '5550001234',
      amr: ['pwd'],
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'id',
    name: 'third-party client: no act, no custom claims, no authorization_details',
    mint: async (w) =>
      (await codeGrant(w, { clientId: 'acme-assistant', authorizationDetails: [MCP_DETAIL] })).idToken,
    header: JWT_HEADER,
    claims: {
      ...personIdIdentity,
      roles: ['user'],
      amr: ['pwd'],
      ...registered(600, 'acme-assistant'),
    },
  },
  {
    kind: 'id',
    name: 'operator account with a fresh passkey under the rule: platform_role, amr, auth_time',
    world: { settings: PASSKEY_RULE_ON },
    mint: async (w) =>
      (
        await codeGrant(w, {
          user: operator,
          clientId: 'inite-console',
          authnContext: { amr: ['pwd'], acr: undefined, passkeyAt: PASSKEY_AT },
        })
      ).idToken,
    header: JWT_HEADER,
    claims: {
      sub: operator.did,
      email: operator.email,
      email_verified: true,
      name: operator.name,
      picture: operator.avatarUrl,
      roles: ['superadmin', 'user'],
      platform_role: 'superadmin',
      amr: ['pwd', 'fido'],
      auth_time: PASSKEY_AUTH_TIME,
      ...registered(300, 'inite-console'),
    },
  },
  {
    kind: 'id',
    name: 'refresh_token grant: the stored nonce and amr',
    world: { storedRefreshToken: storedRefreshToken({ nonce: 'n-stored', amr: ['pwd'] }) },
    mint: async (w) => (await refresh(w)).idToken,
    header: JWT_HEADER,
    claims: {
      ...personIdIdentity,
      roles: ['user'],
      nonce: 'n-stored',
      amr: ['pwd'],
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'id',
    name: 'refresh_token grant: the stored auth_time, not the time of the refresh',
    world: { storedRefreshToken: storedRefreshToken({ amr: ['pwd'], authTime: SIGNED_IN_AT }) },
    mint: async (w) => (await refresh(w)).idToken,
    header: JWT_HEADER,
    claims: {
      ...personIdIdentity,
      roles: ['user'],
      amr: ['pwd'],
      auth_time: SIGNED_IN_AUTH_TIME,
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'id',
    name: 'operator under the passkey rule: auth_time is the passkey ceremony, whatever the session says',
    world: { settings: PASSKEY_RULE_ON },
    mint: async (w) =>
      (
        await codeGrant(w, {
          user: operator,
          clientId: 'inite-console',
          authnContext: { amr: ['pwd'], acr: undefined, passkeyAt: PASSKEY_AT, authTime: new Date(NOW.getTime() - 60 * 1000) },
        })
      ).idToken,
    header: JWT_HEADER,
    claims: {
      sub: operator.did,
      email: operator.email,
      email_verified: true,
      name: operator.name,
      picture: operator.avatarUrl,
      roles: ['superadmin', 'user'],
      platform_role: 'superadmin',
      amr: ['pwd', 'fido'],
      auth_time: PASSKEY_AUTH_TIME,
      ...registered(300, 'inite-console'),
    },
  },
  {
    kind: 'id',
    name: 'device_code grant approved by a session whose sign-in time is known: auth_time alone',
    mint: async (w) => (await deviceGrant(w, { authnContext: { authTime: SIGNED_IN_AT } })).idToken,
    header: JWT_HEADER,
    claims: {
      ...personIdIdentity,
      roles: ['user'],
      auth_time: SIGNED_IN_AUTH_TIME,
      ...registered(600, 'acme-assistant'),
    },
  },
  {
    kind: 'access',
    name: 'a known sign-in time changes nothing in the access token',
    mint: async (w) =>
      (await codeGrant(w, { authnContext: { amr: ['pwd'], acr: undefined, passkeyAt: null, authTime: SIGNED_IN_AT } }))
        .accessToken,
    header: JWT_HEADER,
    claims: {
      ...personAccessIdentity('inite-estate'),
      roles: ['user'],
      scope: 'openid profile email',
      ...registered(600, 'inite-estate'),
    },
  },
  {
    kind: 'id',
    name: 'device_code grant with no authentication context: no amr',
    mint: async (w) => (await deviceGrant(w)).idToken,
    header: JWT_HEADER,
    claims: {
      ...personIdIdentity,
      roles: ['user'],
      ...registered(600, 'acme-assistant'),
    },
  },

  // ── client: client_credentials ───────────────────────────────────────────
  {
    kind: 'client',
    name: 'provisioned client of a tenant, no resource: sub is the tenant, aud the first allowed audience',
    mint: async (w) => (await machine(w, 'svc-sync')).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: 'co_acme',
      client_id: 'svc-sync',
      token_use: 'client',
      scopes: ['brain:read', 'brain:write'],
      scope: 'brain:read brain:write',
      policy: ['tenant-default'],
      ...registered(300, 'brain'),
    },
  },
  {
    kind: 'client',
    name: 'provisioned client of a tenant with a resource and a narrower scope',
    mint: async (w) =>
      (await machine(w, 'svc-sync', { audience: 'https://brain.example.test', requestedScope: 'brain:read' }))
        .accessToken,
    header: JWT_HEADER,
    claims: {
      sub: 'co_acme',
      client_id: 'svc-sync',
      token_use: 'client',
      scopes: ['brain:read'],
      scope: 'brain:read',
      policy: ['tenant-default'],
      ...registered(300, 'https://brain.example.test'),
    },
  },
  {
    kind: 'client',
    name: 'provisioned client of no tenant and no audience list: sub and aud are the client id',
    mint: async (w) => (await machine(w, 'svc-plain')).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: 'svc-plain',
      client_id: 'svc-plain',
      token_use: 'client',
      scopes: ['billing:read'],
      scope: 'billing:read',
      ...registered(300, 'svc-plain'),
    },
  },
  {
    kind: 'client',
    name: 'self-registered agent: sub is its did:web',
    mint: async (w) => (await machine(w, SELF_AGENT_ID)).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: `did:web:auth.example.test:agents:${SELF_AGENT_ID}`,
      client_id: SELF_AGENT_ID,
      token_use: 'client',
      scopes: ['openid', 'wallet:pay', 'billing:account'],
      scope: 'openid wallet:pay billing:account',
      ...registered(300, SELF_AGENT_ID),
    },
  },
  {
    kind: 'client',
    name: 'DPoP-bound: cnf.jkt',
    mint: async (w) => (await machine(w, 'svc-plain', { dpopJkt: DPOP_JKT })).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: 'svc-plain',
      client_id: 'svc-plain',
      token_use: 'client',
      scopes: ['billing:read'],
      scope: 'billing:read',
      cnf: { jkt: DPOP_JKT },
      ...registered(300, 'svc-plain'),
    },
  },
  {
    kind: 'client',
    name: 'certificate-bound (mTLS): cnf.x5t#S256',
    mint: async (w) => (await machine(w, 'svc-plain', { certThumbprint: CERT_THUMBPRINT })).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: 'svc-plain',
      client_id: 'svc-plain',
      token_use: 'client',
      scopes: ['billing:read'],
      scope: 'billing:read',
      cnf: { 'x5t#S256': CERT_THUMBPRINT },
      ...registered(300, 'svc-plain'),
    },
  },
  {
    kind: 'client',
    name: 'both a DPoP key and a certificate: cnf carries both',
    mint: async (w) =>
      (await machine(w, 'svc-plain', { dpopJkt: DPOP_JKT, certThumbprint: CERT_THUMBPRINT })).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: 'svc-plain',
      client_id: 'svc-plain',
      token_use: 'client',
      scopes: ['billing:read'],
      scope: 'billing:read',
      cnf: { jkt: DPOP_JKT, 'x5t#S256': CERT_THUMBPRINT },
      ...registered(300, 'svc-plain'),
    },
  },
  {
    kind: 'client',
    name: 'the machine lifetime setting is the token lifetime',
    world: { settings: { JWT_M2M_ACCESS_TOKEN_EXPIRY: '90s' } },
    mint: async (w) => (await machine(w, 'svc-plain')).accessToken,
    header: JWT_HEADER,
    claims: {
      sub: 'svc-plain',
      client_id: 'svc-plain',
      token_use: 'client',
      scopes: ['billing:read'],
      scope: 'billing:read',
      ...registered(90, 'svc-plain'),
    },
  },

  // ── delegated: RFC 8693 token exchange ──────────────────────────────────
  {
    kind: 'delegated',
    name: "a person's token exchanged by its client: act is the client, tenant claims carried",
    world: { settings: RBAC_ON, memberships: [ACME_MEMBERSHIP] },
    mint: async (w) =>
      exchange(w, { clientId: 'inite-estate', subjectToken: (await codeGrant(w)).accessToken }),
    header: JWT_HEADER,
    claims: {
      sub: person.did,
      client_id: 'inite-estate',
      act: { sub: 'inite-estate' },
      token_use: 'exchange',
      scopes: ['openid', 'profile', 'email'],
      scope: 'openid profile email',
      org: 'co_acme',
      org_id: 'org-acme-0001',
      org_role: 'admin',
      org_slug: 'acme',
      roles: ['user'],
      ...registered(300, 'inite-estate'),
    },
  },
  {
    kind: 'delegated',
    name: 'with an actor token: act is the actor, client_id beside it',
    mint: async (w) =>
      exchange(w, {
        clientId: 'acme-assistant',
        subjectToken: (await codeGrant(w, { clientId: 'acme-assistant' })).accessToken,
        actorToken: (await machine(w, 'acme-assistant', { requestedScope: 'openid' })).accessToken,
        scope: 'openid',
      }),
    header: JWT_HEADER,
    claims: {
      sub: person.did,
      client_id: 'acme-assistant',
      act: { sub: 'acme-assistant', client_id: 'acme-assistant' },
      token_use: 'exchange',
      scopes: ['openid'],
      scope: 'openid',
      roles: ['user'],
      policy: ['strict'],
      packs: ['base'],
      ...registered(300, 'acme-assistant'),
    },
  },
  {
    kind: 'delegated',
    name: 'only the MCP entries of authorization_details cross the exchange; a resource is the audience',
    mint: async (w) =>
      exchange(w, {
        clientId: 'svc-sync',
        resource: 'https://brain.example.test',
        subjectToken: (
          await codeGrant(w, {
            audience: 'svc-sync',
            scope: 'openid brain:read',
            authorizationDetails: [MCP_DETAIL, PAYMENT_DETAIL],
          })
        ).accessToken,
      }),
    header: JWT_HEADER,
    claims: {
      sub: person.did,
      client_id: 'svc-sync',
      act: { sub: 'svc-sync' },
      token_use: 'exchange',
      scopes: ['brain:read'],
      scope: 'brain:read',
      roles: ['user'],
      policy: ['tenant-default'],
      authorization_details: [MCP_DETAIL],
      ...registered(300, 'https://brain.example.test'),
    },
  },
  {
    kind: 'delegated',
    name: "an operator's token with a fresh passkey keeps platform_role, amr and auth_time",
    world: { settings: PASSKEY_RULE_ON },
    mint: async (w) =>
      exchange(w, {
        clientId: 'inite-console',
        subjectToken: (
          await codeGrant(w, {
            user: operator,
            clientId: 'inite-console',
            authnContext: { amr: [PASSKEY_AMR], acr: undefined, passkeyAt: PASSKEY_AT },
          })
        ).accessToken,
      }),
    header: JWT_HEADER,
    claims: {
      sub: operator.did,
      client_id: 'inite-console',
      act: { sub: 'inite-console' },
      token_use: 'exchange',
      scopes: ['openid', 'profile', 'email'],
      scope: 'openid profile email',
      roles: ['superadmin', 'user'],
      platform_role: 'superadmin',
      amr: ['fido'],
      auth_time: PASSKEY_AUTH_TIME,
      ...registered(300, 'inite-console'),
    },
  },
  {
    kind: 'delegated',
    name: "a client's own client_credentials token: sub stays the tenant",
    mint: async (w) =>
      exchange(w, { clientId: 'svc-sync', subjectToken: (await machine(w, 'svc-sync')).accessToken }),
    header: JWT_HEADER,
    claims: {
      sub: 'co_acme',
      client_id: 'svc-sync',
      act: { sub: 'svc-sync' },
      token_use: 'exchange',
      scopes: ['brain:read', 'brain:write'],
      scope: 'brain:read brain:write',
      policy: ['tenant-default'],
      ...registered(300, 'brain'),
    },
  },

  // ── demo: the demo grant ─────────────────────────────────────────────────
  {
    kind: 'demo',
    name: 'the owner persona in the demo organisation',
    mint: (w) => demoToken(w, 'owner'),
    header: JWT_HEADER,
    claims: {
      sub: 'did:key:z6Mk-demo-owner',
      client_id: 'inite-estate',
      userId: 'demo-owner',
      email: 'ana@demo.invalid',
      email_verified: false,
      name: 'Ana Demo',
      picture: null,
      roles: ['owner'],
      org: DEMO_ORG_COMPANY_ID,
      org_id: DEMO_ORG_ID,
      org_slug: DEMO_ORG_SLUG,
      org_role: 'owner',
      demo: true,
      demo_persona: 'owner',
      scope: 'openid profile estate:read',
      ...registered(7200, 'inite-estate'),
    },
  },
  {
    kind: 'demo',
    name: 'the manager persona: admin is in org_role, and roles falls back to user',
    mint: (w) => demoToken(w, 'manager'),
    header: JWT_HEADER,
    claims: {
      sub: 'did:key:z6Mk-demo-manager',
      client_id: 'inite-estate',
      userId: 'demo-manager',
      email: 'bruno@demo.invalid',
      email_verified: false,
      name: 'Bruno Demo',
      picture: null,
      roles: ['user'],
      org: DEMO_ORG_COMPANY_ID,
      org_id: DEMO_ORG_ID,
      org_slug: DEMO_ORG_SLUG,
      org_role: 'admin',
      demo: true,
      demo_persona: 'manager',
      scope: 'openid profile estate:read',
      ...registered(7200, 'inite-estate'),
    },
  },

  // ── logout: the back-channel logout token ────────────────────────────────
  {
    kind: 'logout',
    name: 'with the session id',
    world: { storedRefreshToken: undefined },
    mint: (w) => logoutToken(w, { userDid: person.did, sid: 'sess-42' }),
    header: JWT_HEADER,
    claims: {
      sub: person.did,
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
      jti: '<uuid>',
      sid: 'sess-42',
      ...registered(120, 'acme-assistant'),
    },
  },
  {
    kind: 'logout',
    name: 'without a session id: sub alone',
    mint: (w) => logoutToken(w, { userDid: person.did }),
    header: JWT_HEADER,
    claims: {
      sub: person.did,
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
      jti: '<uuid>',
      ...registered(120, 'acme-assistant'),
    },
  },

  // ── event: the security event token (RFC 8417) ───────────────────────────
  {
    kind: 'event',
    name: 'a CAEP event with its claims, for several receivers: no exp',
    mint: (w) =>
      eventToken(w, {
        eventType: CAEP_EVENTS.sessionRevoked,
        subject: person.did,
        audience: ['https://rp-a.example.test', 'https://rp-b.example.test'],
        claims: { reason_admin: { en: 'signed out' } },
      }),
    header: SET_HEADER,
    claims: {
      sub_id: { format: 'iss_sub', iss: ISSUER, sub: person.did },
      events: { [CAEP_EVENTS.sessionRevoked]: { reason_admin: { en: 'signed out' } } },
      iss: ISSUER,
      sub: person.did,
      aud: ['https://rp-a.example.test', 'https://rp-b.example.test'],
      iat: IAT,
      jti: '<uuid>',
    },
  },
  {
    kind: 'event',
    name: 'an event without claims: an empty object under its type',
    mint: (w) =>
      eventToken(w, {
        eventType: CAEP_EVENTS.tokenClaimsChange,
        subject: person.did,
        audience: ['https://rp-a.example.test'],
      }),
    header: SET_HEADER,
    claims: {
      sub_id: { format: 'iss_sub', iss: ISSUER, sub: person.did },
      events: { [CAEP_EVENTS.tokenClaimsChange]: {} },
      iss: ISSUER,
      sub: person.did,
      aud: ['https://rp-a.example.test'],
      iat: IAT,
      jti: '<uuid>',
    },
  },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The one random claim: checked for its shape, then read as a fixed word. */
function withoutRandom(claims: Record<string, unknown>): Record<string, unknown> {
  if (!('jti' in claims)) return claims;
  expect(claims.jti).toMatch(UUID);
  return { ...claims, jti: '<uuid>' };
}

describe('token claim contract', () => {
  beforeAll(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it('the fixed clock is the instant the table is written for', () => {
    expect(Math.floor(Date.now() / 1000)).toBe(IAT);
  });

  it.each(ROWS.map((row) => [row.kind, row.name, row] as const))('%s: %s', async (_kind, _name, row) => {
    const token = await row.mint(world(row.world));
    const { header, claims: raw } = decode(token);
    const claims = withoutRandom(raw);

    // Readable first (a diff by name), then exact: names, order and values.
    expect(header).toEqual(row.header);
    expect(JSON.stringify(header)).toBe(JSON.stringify(row.header));
    expect(claims).toEqual(row.claims);
    expect(Object.keys(claims)).toEqual(Object.keys(row.claims));
    expect(JSON.stringify(claims)).toBe(JSON.stringify(row.claims));
    // The marks introspection tells the kinds apart by (oauth/introspection-decision.ts).
    expect(introspectedKind(raw)).toBe(row.kind);
  });

  it('has a row for every kind of token this server signs', () => {
    const kinds: Kind[] = ['session', 'access', 'id', 'client', 'delegated', 'demo', 'logout', 'event'];
    expect([...new Set(ROWS.map((r) => r.kind))].sort()).toEqual([...kinds].sort());
  });

  describe('with JWT_ISSUER unset, every kind states the same default issuer', () => {
    const DEFAULT_ISSUER = 'http://localhost:3002';
    const unset = { env: { JWT_ISSUER: undefined } };
    const cases: Array<[Kind, WorldOptions, (w: World) => Promise<string> | string]> = [
      ['session', unset, (w) => w.auth.generateTokenForUser(person)],
      ['access', unset, async (w) => (await codeGrant(w)).accessToken],
      ['id', unset, async (w) => (await codeGrant(w)).idToken],
      ['client', unset, async (w) => (await machine(w, 'svc-plain')).accessToken],
      [
        'delegated',
        unset,
        async (w) => exchange(w, { clientId: 'inite-estate', subjectToken: (await codeGrant(w)).accessToken }),
      ],
      ['demo', unset, (w) => demoToken(w, 'staff')],
      ['logout', unset, (w) => logoutToken(w, { userDid: person.did })],
      [
        'event',
        unset,
        (w) => eventToken(w, { eventType: CAEP_EVENTS.sessionRevoked, subject: person.did, audience: ['rp'] }),
      ],
    ];

    it.each(cases)('%s', async (_kind, options, mint) => {
      expect(decode(await mint(world(options))).claims.iss).toBe(DEFAULT_ISSUER);
    });

    it('the session token is for that issuer, and an agent is named under it', async () => {
      const w = world(unset);
      expect(decode(w.auth.generateTokenForUser(person)).claims.aud).toBe(DEFAULT_ISSUER);
      const agent = decode((await machine(w, SELF_AGENT_ID)).accessToken).claims;
      expect(agent.sub).toBe(`did:web:localhost%3A3002:agents:${SELF_AGENT_ID}`);
      const acting = decode((await codeGrant(w, { clientId: 'acme-assistant' })).accessToken).claims;
      expect(acting.act).toEqual({ sub: `did:web:localhost%3A3002:agents:${AGENT_ID}`, client_id: 'acme-assistant' });
      const event = decode(
        await eventToken(w, { eventType: CAEP_EVENTS.sessionRevoked, subject: person.did, audience: ['rp'] }),
      ).claims;
      expect(event.sub_id).toEqual({ format: 'iss_sub', iss: DEFAULT_ISSUER, sub: person.did });
    });
  });
});
