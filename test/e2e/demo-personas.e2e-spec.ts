import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { loadManifests } from '../../src/clients/load';
import { deriveClient } from '../../src/clients/manifest';
import { closeDb, db } from './support/db';
import { REDIRECT_URI, unique } from './support/flows';
import { claims, Visitor } from './support/http';

/**
 * The demo personas a product declares, end to end: the suite's clinic
 * (test/e2e/fixtures/clients/inite-e2e-clinic.json) lists an owner, a
 * manager, a nurse and a receptionist; the global setup seeded their
 * accounts with scripts/seed-demo-org.ts, and the client's row below is the
 * one its manifest derives, as clients-apply writes it.
 */

const TOKEN = '/v1/oauth/token';
const CLINIC = 'inite-e2e-clinic';
/** Made for this run; the rows store its hash like any confidential client's. */
const SECRET = randomBytes(24).toString('hex');
const DEMO_ORG_ID = 'a7a71c00-de00-4000-8000-000000000001';

const visitor = new Visitor();

const ask = (clientId: string, persona: string) =>
  visitor.post(TOKEN, {
    form: {
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token_type: 'urn:inite:params:oauth:token-type:demo-persona',
      subject_token: `demo:${persona}`,
      client_id: clientId,
      client_secret: SECRET,
      // Asked for and never given: a demo token is read-only and is not refreshed.
      scope: 'openid profile email offline_access admin',
    },
  });

/** A product client with this stored declaration (null: none). */
async function product(demoPersonas: unknown): Promise<string> {
  const clientId = `inite-e2e${unique()}`;
  await db().oAuthClient.create({
    data: {
      clientId,
      clientSecretHash: await bcrypt.hash(SECRET, 4),
      name: 'E2E product',
      redirectUris: [REDIRECT_URI],
      allowedScopes: ['openid', 'profile'],
      firstParty: true,
      demoPersonas: demoPersonas === null ? Prisma.DbNull : (demoPersonas as Prisma.InputJsonValue),
    },
  });
  return clientId;
}

/** The audit rows of this client's demo requests, waited for: they are written after the answer. */
async function audited(clientId: string, event: string, atLeast: number) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const rows = await db().oAuthAuditLog.findMany({ where: { clientId, event }, orderBy: { ts: 'asc' } });
    if (rows.length >= atLeast) return rows;
    await new Promise((r) => setTimeout(r, 100));
  }
  return [];
}

beforeAll(async () => {
  const manifest = loadManifests(join(__dirname, 'fixtures', 'clients')).find((m) => m.clientId === CLINIC)!;
  const row = deriveClient(manifest);
  await db().oAuthClient.create({
    data: { ...row, demoPersonas: row.demoPersonas as unknown as Prisma.InputJsonValue, clientSecretHash: await bcrypt.hash(SECRET, 4) },
  });
});

afterAll(closeDb);

describe('a product that declares its demo personas', () => {
  it.each([
    ['owner', 'owner', 'ana@demo.invalid'],
    ['manager', 'admin', 'bruno@demo.invalid'],
    ['nurse', 'member', 'nurse.e2e-clinic@demo.invalid'],
    ['receptionist', 'viewer', 'receptionist.e2e-clinic@demo.invalid'],
  ])('demo:%s is a two-hour read-only token holding %s in the demo org', async (persona, orgRole, email) => {
    const res = await ask(CLINIC, persona);
    expect(res.status).toBe(200);
    expect(res.body.refresh_token).toBeUndefined();
    expect(res.body.id_token).toBeUndefined();
    expect(res.body.expires_in).toBe(7200);
    expect(res.body.scope).toBe('openid profile e2e_clinic:read');
    const c = claims(res.body.access_token as string);
    expect(c).toMatchObject({ demo: true, demo_persona: persona, org_id: DEMO_ORG_ID, org_role: orgRole, email, aud: CLINIC, client_id: CLINIC });
    expect(c.platform_role).toBeUndefined();
    expect(c.roles).not.toContain('admin');
    expect(c.roles).not.toContain('superadmin');
    expect(Number(c.exp) - Number(c.iat)).toBe(7200);
  });

  it('every persona is another account, none with a credential', async () => {
    const subs = new Set<string>();
    for (const persona of ['owner', 'manager', 'nurse', 'receptionist']) {
      subs.add(String(claims((await ask(CLINIC, persona)).body.access_token as string).sub));
    }
    expect(subs.size).toBe(4);
    const nurse = await db().user.findUniqueOrThrow({
      where: { email: 'nurse.e2e-clinic@demo.invalid' },
      include: { _count: { select: { passkeys: true, oauthIdentities: true, wallets: true } } },
    });
    expect(nurse.passwordHash).toBeNull();
    expect(nurse._count).toEqual({ passkeys: 0, oauthIdentities: 0, wallets: 0 });
    expect(nurse.metadata).toEqual({ isDemo: true, persona: 'nurse', demoClient: CLINIC });
  });

  it('refuses a persona it does not declare, the family\'s "staff" included, and says no more than invalid_grant', async () => {
    for (const persona of ['staff', 'doctor', 'superadmin', 'Nurse', 'nurse%20x']) {
      const res = await ask(CLINIC, persona);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_grant');
      expect(res.body.access_token).toBeUndefined();
    }
    const rows = await audited(CLINIC, 'token.failed.demo', 5);
    expect(rows.map((r) => r.errorMessage).sort()).toEqual(['persona_not_declared', 'persona_not_declared', 'persona_not_declared', 'unknown_persona', 'unknown_persona']);
    expect(rows.map((r) => (r.metadata as { persona: string | null }).persona).sort()).toEqual(['doctor', 'staff', 'superadmin', null, null].sort());
    expect((await audited(CLINIC, 'token.issued.demo', 1)).length).toBeGreaterThan(0);
  });

  it("the nurse's token is not a sign-in at this server and holds no grant", async () => {
    const token = (await ask(CLINIC, 'nurse')).body.access_token as string;
    for (const path of ['/v1/oauth/userinfo', '/v1/auth/me', '/v1/auth/session/active', '/v1/oauth/consents', '/v1/admin/users', '/v1/admin/organizations']) {
      expect((await visitor.get(path, { bearer: token })).status).toBe(401);
    }
    const code = await visitor.post('/v1/oauth/consent/request', {
      bearer: token,
      json: { clientId: 'inite-cli', redirectUri: REDIRECT_URI, codeChallenge: 'x'.repeat(43) },
    });
    expect(code.status).toBe(401);
    const introspected = await visitor.post('/v1/oauth/introspect', { form: { token, client_id: CLINIC, client_secret: SECRET } });
    expect(introspected.body.active).toBe(false);
    const nurse = await db().user.findUniqueOrThrow({ where: { email: 'nurse.e2e-clinic@demo.invalid' } });
    expect(await db().refreshToken.count({ where: { userId: nurse.id } })).toBe(0);
    expect(await db().authorizationCode.count({ where: { userId: nurse.id } })).toBe(0);
  });

  it('a persona address signs in through no other door', async () => {
    const email = 'nurse.e2e-clinic@demo.invalid';
    const password = await new Visitor().post('/v1/auth/password/login', { json: { email, password: `E2e-${randomBytes(18).toString('base64url')}` } });
    expect(password.status).toBeGreaterThanOrEqual(400);
    expect(password.body.access_token).toBeUndefined();
  });
});

describe('what a declaration cannot do', () => {
  it('a product with no declaration is offered the three and not the clinic\'s nurse', async () => {
    const plain = await product(null);
    for (const persona of ['owner', 'manager', 'staff']) expect((await ask(plain, persona)).status).toBe(200);
    const res = await ask(plain, 'nurse');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_grant');
  });

  it("another product's declaration of the same key does not reach the clinic's nurse", async () => {
    const other = await product([{ key: 'nurse', orgRole: 'owner', name: 'Dora Demo' }]);
    const res = await ask(other, 'nurse');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_grant');
    expect((await audited(other, 'token.failed.demo', 1))[0]?.errorMessage).toBe('persona_not_demo');
  });

  it.each([
    ['a platform role', [{ key: 'nurse', orgRole: 'superadmin', name: 'Dora Demo' }]],
    ['a scope', [{ key: 'nurse', orgRole: 'member', name: 'Dora Demo', scopes: ['admin'] }]],
    ["another role for the family's owner", [{ key: 'owner', orgRole: 'member', name: 'Ana Demo' }]],
    ['thirteen personas', Array.from({ length: 13 }, (_, i) => ({ key: `p${i}`, orgRole: 'member', name: 'Dora Demo' }))],
  ])('a stored declaration with %s gives the client no demo at all', async (_what, stored) => {
    const broken = await product(stored);
    for (const persona of ['owner', 'nurse']) {
      const res = await ask(broken, persona);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_grant');
    }
    expect((await audited(broken, 'token.failed.demo', 2)).every((r) => r.errorMessage === 'client_personas_invalid')).toBe(true);
  });

  it('a declared persona whose membership says more than its declaration is refused', async () => {
    const receptionist = await db().user.findUniqueOrThrow({ where: { email: 'receptionist.e2e-clinic@demo.invalid' } });
    const where = { userId_organizationId: { userId: receptionist.id, organizationId: DEMO_ORG_ID } };
    await db().membership.update({ where, data: { role: 'owner' } });
    try {
      const res = await ask(CLINIC, 'receptionist');
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_grant');
    } finally {
      await db().membership.update({ where, data: { role: 'viewer' } });
    }
    expect((await ask(CLINIC, 'receptionist')).status).toBe(200);
  });
});
