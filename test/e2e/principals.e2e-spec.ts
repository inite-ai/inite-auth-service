import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { closeDb, db } from './support/db';
import { login, REDIRECT_URI, RESOURCE, signedInPerson, unique } from './support/flows';
import { claims, Visitor } from './support/http';

const TOKEN = '/v1/oauth/token';
/** Made for this run; the row stores its hash like any confidential client's. */
const CLIENT_SECRET = randomBytes(24).toString('hex');

/** Endpoints that answer about the person who is signed in. */
const PERSON_ENDPOINTS = [
  '/v1/oauth/userinfo',
  '/v1/auth/me',
  '/v1/auth/identity/me',
  '/v1/auth/identity/export',
  '/v1/auth/session/active',
];

afterAll(closeDb);

describe('a demo token', () => {
  let demoToken: string;
  const visitor = new Visitor();

  beforeAll(async () => {
    // A product backend: first-party and confidential, the only kind the demo grant serves.
    const clientId = `inite-e2e${unique()}`;
    await db().oAuthClient.create({
      data: {
        clientId,
        clientSecretHash: await bcrypt.hash(CLIENT_SECRET, 4),
        name: 'E2E product',
        redirectUris: [REDIRECT_URI],
        allowedScopes: ['openid', 'profile'],
        firstParty: true,
      },
    });
    const res = await visitor.post(TOKEN, {
      form: {
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token_type: 'urn:inite:params:oauth:token-type:demo-persona',
        subject_token: 'demo:owner',
        client_id: clientId,
        client_secret: CLIENT_SECRET,
      },
    });
    if (res.status !== 200)
      throw new Error(`demo grant: ${res.status} ${JSON.stringify(res.body)}`);
    expect(res.body.refresh_token).toBeUndefined();
    demoToken = res.body.access_token as string;
  });

  it('says it is one, for the product that asked and nobody else', () => {
    const c = claims(demoToken);
    expect(c.demo).toBe(true);
    expect(c.aud).toBe(c.client_id);
    expect(String(c.scope).split(' ')).not.toContain('offline_access');
  });

  it.each([
    ...PERSON_ENDPOINTS,
    '/v1/oauth/consents',
    '/v1/admin/users',
    '/v1/admin/organizations',
  ])('is not a sign-in at %s', async (path) => {
    const res = await visitor.get(path, { bearer: demoToken });
    expect(res.status).toBe(401);
  });

  it('cannot be turned into a code, a device approval or a refresh token', async () => {
    const code = await visitor.post('/v1/oauth/create-code', {
      bearer: demoToken,
      json: { clientId: 'inite-cli', redirectUri: REDIRECT_URI, codeChallenge: 'x'.repeat(43) },
    });
    expect(code.status).toBeGreaterThanOrEqual(400);
    expect(code.body.code).toBeUndefined();

    const approve = await visitor.post('/v1/oauth/device/approve', {
      bearer: demoToken,
      json: { user_code: 'ZZZZ-ZZZZ', decision: 'approve' },
    });
    expect(approve.status).toBe(401);

    const persona = await db().user.findUniqueOrThrow({ where: { email: 'ana@demo.invalid' } });
    expect(await db().refreshToken.count({ where: { userId: persona.id } })).toBe(0);
    expect(await db().authorizationCode.count({ where: { userId: persona.id } })).toBe(0);
  });
});

describe('a client_credentials token', () => {
  let machineToken: string;
  const visitor = new Visitor();

  beforeAll(async () => {
    const reg = await visitor.post('/v1/oauth/register', {
      json: {
        grant_types: ['client_credentials'],
        token_endpoint_auth_method: 'client_secret_post',
      },
    });
    const res = await visitor.post(TOKEN, {
      form: {
        grant_type: 'client_credentials',
        client_id: reg.body.client_id as string,
        client_secret: reg.body.client_secret as string,
        resource: RESOURCE,
      },
    });
    if (res.status !== 200) throw new Error(`client_credentials: ${res.status}`);
    machineToken = res.body.access_token as string;
  });

  it.each(PERSON_ENDPOINTS)('is refused at %s, which is for a person', async (path) => {
    const res = await visitor.get(path, { bearer: machineToken });
    expect(res.status).toBe(401);
  });

  it.todo('is refused at every person-only endpoint — enabled with the access-policy change');

  it('is not an administrator', async () => {
    for (const path of [
      '/v1/admin/users',
      '/v1/admin/stats',
      '/v1/admin/settings',
      '/v1/admin/organizations',
    ]) {
      const res = await visitor.get(path, { bearer: machineToken });
      expect(res.status).toBe(403);
    }
  });
});

describe('an organisation admin', () => {
  it('is not a platform admin at the admin API', async () => {
    const visitor = new Visitor();
    const person = await signedInPerson(visitor);
    const id = unique();
    const own = await db().organization.create({
      data: { companyId: `co_e2e_${id}`, slug: `e2e-${id}`, name: 'E2E organisation' },
    });
    const other = await db().organization.create({
      data: {
        companyId: `co_e2e_other_${id}`,
        slug: `e2e-other-${id}`,
        name: 'Another organisation',
      },
    });
    await db().membership.create({
      data: { userId: person.userId, organizationId: own.id, role: 'admin', status: 'active' },
    });
    // Sign in again: the membership exists now.
    const token = await login(visitor, person);

    const platformOnly = [
      '/v1/admin/stats',
      '/v1/admin/users',
      `/v1/admin/users/${person.userId}`,
      '/v1/admin/settings',
      '/v1/admin/organizations',
      `/v1/admin/organizations/${other.id}`,
      `/v1/admin/organizations/${other.id}/members`,
    ];
    for (const path of platformOnly) {
      const res = await visitor.get(path, { bearer: token });
      expect(res.status).toBe(403);
    }

    const created = await visitor.post('/v1/admin/organizations', {
      bearer: token,
      json: { name: 'Made by an org admin', slug: `e2e-made-${id}` },
    });
    expect(created.status).toBe(403);
    expect(await db().organization.count({ where: { slug: `e2e-made-${id}` } })).toBe(0);
  });

  it('gets nothing from the admin API without a token', async () => {
    const res = await new Visitor().get('/v1/admin/users');
    expect(res.status).toBe(401);
  });
});
