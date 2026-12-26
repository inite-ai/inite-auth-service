import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { OAuthClient } from '@prisma/client';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { isDemoPersonaUser } from '../../auth/demo-boundary';
import { deriveClient, manifestProblems, planApply, type ClientManifest } from '../../clients/manifest';
import { MetricsService } from '../../common/metrics.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import {
  clientDemoPersonas,
  DEMO_PERSONAS_PER_CLIENT_MAX,
  demoPersonaAccounts,
  demoPersonaEmail,
  demoPersonasProblems,
  parseDemoPersonas,
} from '../../organizations/demo-personas';
import { DEMO_ORG_COMPANY_ID, DEMO_ORG_ID, DEMO_ORG_SLUG, DEMO_PERSONAS } from '../../organizations/demo-tenant';
import { PrismaService } from '../../prisma/prisma.service';
import { DemoGrantService } from '../demo-grant.service';
import { DEMO_SUBJECT_TOKEN_TYPE, demoPersonaKey } from '../demo-grant';
import { TokenRequestBody } from '../dto/oauth-requests';
import { TOKEN_EXCHANGE_GRANT } from '../token-support';
import { emailLookup } from '../../common/email-identity.test-fixture';

/**
 * The demo personas a product declares (organizations/demo-personas.ts): a
 * clinic's client lists a nurse and a receptionist beside the family's owner
 * and manager, and the grant issues for exactly that list.
 */

const HEALTH = [
  { key: 'owner', orgRole: 'owner', name: 'Ana Demo' },
  { key: 'manager', orgRole: 'admin', name: 'Bruno Demo' },
  { key: 'nurse', orgRole: 'member', name: 'Dora Demo' },
  { key: 'receptionist', orgRole: 'viewer', name: 'Elisa Demo' },
] as const;

const demoOrg = { id: DEMO_ORG_ID, companyId: DEMO_ORG_COMPANY_ID, slug: DEMO_ORG_SLUG, name: 'Atlântica Group (demo)', metadata: { isDemo: true } };

const client = (over: Record<string, unknown> = {}) =>
  ({
    clientId: 'inite-health',
    firstParty: true,
    isPublic: false,
    tokenEndpointAuthMethod: 'client_secret_post',
    allowedGrants: ['authorization_code', 'refresh_token'],
    allowedScopes: ['openid', 'profile', 'email', 'offline_access'],
    customClaims: null,
    demoPersonas: HEALTH,
    active: true,
    ...over,
  }) as unknown as OAuthClient;

/** The account seed-demo-org writes for a persona of this client. */
function account(c: OAuthClient, key: string, over: Record<string, unknown> = {}) {
  const p = clientDemoPersonas(c)!.find((x) => x.key === key)!;
  return {
    id: `user-${key}`,
    did: `did:inite:${key}`,
    email: p.email,
    emailVerified: false,
    name: p.name,
    avatarUrl: null,
    passwordHash: null,
    metadata: { isDemo: true, persona: key, ...(p.client ? { demoClient: p.client } : {}) },
    memberships: [{ role: p.orgRole, status: 'active', organizationId: DEMO_ORG_ID, organization: demoOrg }],
    _count: { passkeys: 0, oauthIdentities: 0, wallets: 0 },
    ...over,
  };
}

const body = (subject: string): TokenRequestBody => ({
  grant_type: TOKEN_EXCHANGE_GRANT,
  client_id: 'inite-health',
  client_secret: 'dummy',
  subject_token_type: DEMO_SUBJECT_TOKEN_TYPE,
  subject_token: subject,
});

function setup(rows: Record<string, unknown>[]) {
  const jwt = new JwtService({ secret: 'demo-personas-spec-dummy-signing-key' });
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const metrics = { tokensIssued: { inc: jest.fn() }, tokenFailures: { inc: jest.fn() }, tokenLatency: { startTimer: () => () => undefined } };
  const byEmail = new Map(rows.map((r) => [r.email as string, r]));
  const prisma = { $queryRaw: emailLookup(), user: { findUnique: jest.fn(({ where }: { where: { email: string } }) => Promise.resolve(byEmail.get(where.email) ?? null)) } };
  const config = { get: (k: string, d?: string) => (k === 'JWT_ISSUER' ? 'https://auth.example.test' : d) } as unknown as ConfigService;
  const service = new DemoGrantService(
    prisma as unknown as PrismaService,
    jwt,
    config,
    fakeSettings({ DEMO_GRANT_ENABLED: 'true' }),
    audit as unknown as OAuthAuditService,
    metrics as unknown as MetricsService,
  );
  return { service, jwt, audit, prisma, metrics };
}

const everyAccount = (c: OAuthClient) => clientDemoPersonas(c)!.map((p) => account(c, p.key));
const ctx = { ip: '10.0.0.7', userAgent: 'jest' };

async function refused(p: Promise<unknown>): Promise<unknown> {
  const e = await p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(BadRequestException);
  return (e as BadRequestException).getResponse();
}

describe('a declared persona gets its token', () => {
  it.each(HEALTH.map((p) => [p.key, p.orgRole] as const))('demo:%s holds %s in the demo org and says which persona it is', async (key, orgRole) => {
    const c = client();
    const { service, jwt, audit } = setup(everyAccount(c));
    const out = await service.issue({ body: body(`demo:${key}`), client: c, ctx });
    const claims = jwt.decode(out.access_token);
    expect(claims).toMatchObject({ demo: true, demo_persona: key, org_id: DEMO_ORG_ID, org_role: orgRole, client_id: 'inite-health', scope: 'openid profile health:read' });
    expect(claims.exp - claims.iat).toBe(7200);
    expect(claims).not.toHaveProperty('platform_role');
    // `roles` never says admin or superadmin for a persona (issued-roles.ts).
    expect(claims.roles).toEqual([orgRole === 'admin' ? 'user' : orgRole]);
    expect(out).not.toHaveProperty('refresh_token');
    expect(out).not.toHaveProperty('id_token');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ event: 'token.issued.demo', success: true, metadata: expect.objectContaining({ persona: key }) }));
  });

  it("a declared persona is that client's own account; the family's keys stay the family's accounts", () => {
    const personas = clientDemoPersonas(client())!;
    expect(personas.find((p) => p.key === 'owner')).toBe(DEMO_PERSONAS[0]);
    expect(personas.find((p) => p.key === 'nurse')).toEqual({ key: 'nurse', email: 'nurse.health@demo.invalid', name: 'Dora Demo', orgRole: 'member', client: 'inite-health' });
    expect(demoPersonaEmail('inite-travel', 'partner_agent')).toBe('partner_agent.travel@demo.invalid');
    expect(isDemoPersonaUser({ email: 'nurse.health@demo.invalid', metadata: null })).toBe(true);
    expect(isDemoPersonaUser({ email: 'nurse@demo.invalid.example.com', metadata: null })).toBe(false);
  });

  it('the family token says its persona too', async () => {
    const c = client({ clientId: 'inite-estate', demoPersonas: null });
    const { service, jwt } = setup(everyAccount(c));
    const out = await service.issue({ body: { ...body('demo:staff'), client_id: 'inite-estate' }, client: c, ctx });
    expect(jwt.decode(out.access_token)).toMatchObject({ demo_persona: 'staff', org_role: 'member', scope: 'openid profile estate:read' });
  });
});

describe('a persona the client does not declare is refused', () => {
  it('a key outside the declaration, the family\'s own "staff" included', async () => {
    const c = client();
    const { service, audit, prisma, metrics } = setup([...everyAccount(c), account(client({ demoPersonas: null }), 'staff')]);
    for (const key of ['staff', 'doctor', 'admin']) {
      expect(await refused(service.issue({ body: body(`demo:${key}`), client: c, ctx }))).toEqual({ error: 'invalid_grant' });
    }
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ event: 'token.failed.demo', success: false, errorMessage: 'persona_not_declared', metadata: { persona: 'staff' } }));
    expect(metrics.tokenFailures.inc).toHaveBeenCalledWith({ grant_type: 'token_exchange_demo', reason: 'persona_not_declared' });
  });

  it('a client with no declaration is offered the three and nothing else', async () => {
    const c = client({ demoPersonas: null });
    const { service, audit } = setup([...everyAccount(c), account(client(), 'nurse')]);
    expect(await refused(service.issue({ body: body('demo:nurse'), client: c, ctx }))).toEqual({ error: 'invalid_grant' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ errorMessage: 'unknown_persona' }));
  });

  it("another product's persona of the same key is another account", async () => {
    const health = client();
    const travel = client({ clientId: 'inite-travel', demoPersonas: [{ key: 'nurse', orgRole: 'owner', name: 'Dora Demo' }] });
    // Only health's nurse exists: travel's declaration reaches no account of health's.
    const { service, prisma } = setup(everyAccount(health));
    expect(await refused(service.issue({ body: { ...body('demo:nurse'), client_id: 'inite-travel' }, client: travel, ctx }))).toEqual({ error: 'invalid_grant' });
    expect(prisma.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { email: 'nurse.travel@demo.invalid' } }));
  });

  it('a subject that is not a key never reaches the audit as text', async () => {
    const c = client();
    const { service, audit } = setup(everyAccount(c));
    for (const subject of ['demo:', 'demo:Nurse', 'demo:nurse admin', `demo:${'a'.repeat(33)}`, 'demo:../owner', 'nurse', 'demo:nurse\n']) {
      expect(demoPersonaKey(subject)).toBeNull();
      expect(await refused(service.issue({ body: body(subject), client: c, ctx }))).toEqual({ error: 'invalid_grant' });
    }
    for (const [call] of audit.record.mock.calls) expect(call).toMatchObject({ errorMessage: 'unknown_persona', metadata: { persona: null } });
  });
});

describe('a declaration cannot give more than a demo persona has', () => {
  it('the account must be the persona of this client, hold no credential, and hold exactly the declared role', async () => {
    const c = client();
    const broken: Record<string, unknown>[] = [
      { memberships: [{ role: 'owner', status: 'active', organizationId: DEMO_ORG_ID, organization: demoOrg }] },
      { metadata: { isDemo: true, persona: 'nurse' } },
      { metadata: { isDemo: true, persona: 'nurse', demoClient: 'inite-travel' } },
      { metadata: { isDemo: true, persona: 'owner', demoClient: 'inite-health' } },
      { metadata: { persona: 'nurse', demoClient: 'inite-health' } },
      { passwordHash: '$2b$10$x' },
      { _count: { passkeys: 1, oauthIdentities: 0, wallets: 0 } },
      { memberships: [] },
      { memberships: [{ role: 'member', status: 'active', organizationId: DEMO_ORG_ID, organization: { ...demoOrg, metadata: {} } }] },
    ];
    for (const over of broken) {
      const { service, audit } = setup([account(c, 'nurse', over)]);
      expect(await refused(service.issue({ body: body('demo:nurse'), client: c, ctx }))).toEqual({ error: 'invalid_grant' });
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ errorMessage: 'persona_not_demo' }));
    }
  });

  it('an operator account under a persona address still gets no platform role and no admin', async () => {
    const c = client();
    const { service, jwt } = setup([account(c, 'nurse', { metadata: { isDemo: true, persona: 'nurse', demoClient: 'inite-health', isSuperadmin: true, roles: ['superadmin', 'admin'] } })]);
    const claims = jwt.decode((await service.issue({ body: body('demo:nurse'), client: c, ctx })).access_token);
    expect(claims).not.toHaveProperty('platform_role');
    expect(claims.roles).not.toContain('superadmin');
    expect(claims.roles).not.toContain('admin');
  });

  it('a stored declaration that is not valid gives the client no demo at all, the three included', async () => {
    const stored: unknown[] = [
      [],
      'owner',
      { key: 'owner' },
      [{ key: 'nurse', orgRole: 'superadmin', name: 'Dora Demo' }],
      [{ key: 'nurse', orgRole: 'customer', name: 'Dora Demo' }],
      [{ key: 'nurse', orgRole: 'member', name: 'Dora Demo', scopes: ['admin'] }],
      [{ key: 'nurse', orgRole: 'member', name: 'Dora Demo', platformRole: 'superadmin' }],
      [{ key: 'owner', orgRole: 'member', name: 'Ana Demo' }],
      [{ key: 'staff', orgRole: 'owner', name: 'Carla Demo' }],
      [{ key: 'Nurse', orgRole: 'member', name: 'Dora Demo' }],
      [{ key: 'nurse', orgRole: 'member', name: '<b>Dora</b>' }],
      [{ key: 'nurse', orgRole: 'member', name: 'Dora Demo' }, { key: 'nurse', orgRole: 'viewer', name: 'Dora Demo' }],
      Array.from({ length: DEMO_PERSONAS_PER_CLIENT_MAX + 1 }, (_, i) => ({ key: `p${i}`, orgRole: 'member', name: 'Dora Demo' })),
    ];
    for (const demoPersonas of stored) {
      expect(demoPersonasProblems(demoPersonas)).not.toEqual([]);
      expect(parseDemoPersonas(demoPersonas)).toBeNull();
      const c = client({ demoPersonas });
      expect(clientDemoPersonas(c)).toBeNull();
      const { service, audit } = setup(DEMO_PERSONAS.map((p) => account(client({ demoPersonas: null }), p.key)));
      expect(await refused(service.issue({ body: body('demo:owner'), client: c, ctx }))).toEqual({ error: 'invalid_grant' });
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ errorMessage: 'client_personas_invalid' }));
    }
  });

  it('what is stored is the three fields and nothing else', () => {
    expect(parseDemoPersonas(HEALTH)).toEqual(HEALTH);
    expect(parseDemoPersonas(Array.from({ length: DEMO_PERSONAS_PER_CLIENT_MAX }, (_, i) => ({ key: `p${i}`, orgRole: 'member', name: 'Dora Demo' })))).toHaveLength(DEMO_PERSONAS_PER_CLIENT_MAX);
  });

  it('still only a first-party confidential client', async () => {
    for (const over of [{ firstParty: false }, { isPublic: true }, { tokenEndpointAuthMethod: 'none' }, { clientId: 'dcr_abc' }]) {
      const c = client(over);
      const { service } = setup(everyAccount(client()));
      expect(await refused(service.issue({ body: body('demo:nurse'), client: c, ctx }))).toEqual({ error: 'unauthorized_client' });
    }
  });
});

describe('the declaration in a client manifest', () => {
  const manifest = (over: Partial<ClientManifest> = {}): ClientManifest => ({
    clientId: 'inite-health',
    name: 'INITE Health',
    origins: ['https://inite.health'],
    demoPersonas: HEALTH.map((p) => ({ ...p })),
    ...over,
  });
  const problems = (m: ClientManifest) => manifestProblems(m, `${m.clientId}.json`, ['inite.health', 'inite.ai']);

  it('is accepted and becomes the row; a manifest without one keeps the three', () => {
    expect(problems(manifest())).toEqual([]);
    expect(deriveClient(manifest()).demoPersonas).toEqual(HEALTH);
    expect(deriveClient(manifest({ demoPersonas: undefined })).demoPersonas).toBeNull();
  });

  it('is refused when an entry is malformed, on a machine client and on a public one', () => {
    expect(problems(manifest({ demoPersonas: [{ key: 'nurse', orgRole: 'superadmin' as never, name: 'Dora Demo' }] })).join('\n')).toContain('orgRole must be one of owner, admin, member, viewer');
    expect(problems(manifest({ demoPersonas: [{ key: 'nurse', orgRole: 'member', name: 'Dora Demo', scopes: ['admin'] } as never] })).join('\n')).toContain('unknown field "scopes"');
    expect(problems(manifest({ demoPersonas: [] })).join('\n')).toContain('at least one persona');
    const machine = manifest({ kind: 'machine', origins: undefined, scopes: ['billing:checkout'], audiences: ['https://billing.inite.ai/v1'] });
    expect(problems(machine).join('\n')).toContain('a machine client has no demoPersonas');
    const pub = manifest({ overrides: { reason: 'a public PKCE client', public: true, backchannelLogoutUri: null, grants: ['authorization_code'], scopes: ['openid'] } });
    expect(problems(pub).join('\n')).toContain('a public client has no demo');
  });

  it('is compared with the stored row whatever order the database returns its keys in', () => {
    const wanted = deriveClient(manifest());
    const stored = { ...wanted, demoPersonas: HEALTH.map((p) => ({ name: p.name, key: p.key, orgRole: p.orgRole })) };
    expect(planApply([wanted], [stored]).update).toEqual([]);
    const without = planApply([wanted], [{ ...wanted, demoPersonas: null }]);
    expect(without.update[0]?.changes.demoPersonas).toEqual({ from: null, to: HEALTH });
    const other = planApply([wanted], [{ ...wanted, demoPersonas: [...HEALTH].reverse() }]);
    expect(Object.keys(other.update[0]!.changes)).toEqual(['demoPersonas']);
  });

  it('the accounts to seed: the three once, then each declared persona of each client', () => {
    const accounts = demoPersonaAccounts([
      { clientId: 'inite-health', demoPersonas: HEALTH },
      { clientId: 'inite-estate' },
      { clientId: 'inite-travel', demoPersonas: [{ key: 'nurse', orgRole: 'member', name: 'Nora Demo' }] },
      { clientId: 'inite-broken', demoPersonas: [{ key: 'x', orgRole: 'superadmin', name: 'X' }] },
    ]);
    expect(accounts.map((a) => a.email)).toEqual([
      'ana@demo.invalid',
      'bruno@demo.invalid',
      'carla@demo.invalid',
      'nurse.health@demo.invalid',
      'receptionist.health@demo.invalid',
      'nurse.travel@demo.invalid',
    ]);
  });
});
