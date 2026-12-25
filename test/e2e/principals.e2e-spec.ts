import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { closeDb, db } from './support/db';
import { ISSUER } from './support/env';
import { login, REDIRECT_URI, RESOURCE, signedInPerson, unique } from './support/flows';
import { claims, Visitor } from './support/http';
import { personRoutes } from './support/person-routes';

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
    const code = await visitor.post('/v1/oauth/consent/request', {
      bearer: demoToken,
      json: { clientId: 'inite-cli', redirectUri: REDIRECT_URI, codeChallenge: 'x'.repeat(43) },
    });
    expect(code.status).toBe(401);
    expect(code.body.redirect_to).toBeUndefined();
    expect(code.body.ticket).toBeUndefined();

    const asked = await visitor.post('/v1/oauth/device/request', {
      bearer: demoToken,
      json: { user_code: 'ZZZZ-ZZZZ' },
    });
    expect(asked.status).toBe(401);
    const approve = await visitor.post('/v1/oauth/device/approve', {
      bearer: demoToken,
      json: { ticket: 'x'.repeat(43), decision: 'approve' },
    });
    expect(approve.status).toBe(401);

    const persona = await db().user.findUniqueOrThrow({ where: { email: 'ana@demo.invalid' } });
    expect(await db().refreshToken.count({ where: { userId: persona.id } })).toBe(0);
    expect(await db().authorizationCode.count({ where: { userId: persona.id } })).toBe(0);
  });
});

describe('a client_credentials token', () => {
  let machineToken: string;
  let machineGrant: Record<string, string>;
  const visitor = new Visitor();

  beforeAll(async () => {
    const reg = await visitor.post('/v1/oauth/register', {
      json: {
        grant_types: ['client_credentials'],
        token_endpoint_auth_method: 'client_secret_post',
      },
    });
    machineGrant = {
      grant_type: 'client_credentials',
      client_id: reg.body.client_id as string,
      client_secret: reg.body.client_secret as string,
    };
    const res = await visitor.post(TOKEN, { form: { ...machineGrant, resource: RESOURCE } });
    if (res.status !== 200) throw new Error(`client_credentials: ${res.status}`);
    machineToken = res.body.access_token as string;
  });

  it.each(PERSON_ENDPOINTS)('is refused at %s, which is for a person', async (path) => {
    const res = await visitor.get(path, { bearer: machineToken });
    expect(res.status).toBe(401);
  });

  // Every route behind the person guard or the session guard, as the
  // controllers declare them: the list cannot fall behind a new route.
  it('is refused at every route that acts for a person', async () => {
    const routes = personRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(40);
    // The same client asks for a token meant for this server itself: whether
    // or not one is issued, a machine is not a person here.
    const forAuth = await visitor.post(TOKEN, {
      form: { ...machineGrant, resource: ISSUER },
    });
    const tokens = [machineToken, forAuth.body?.access_token as string | undefined].filter(
      (t): t is string => typeof t === 'string',
    );
    const served: string[] = [];
    for (const bearer of tokens) {
      for (const route of routes) {
        const body = route.method === 'GET' ? {} : { json: {} };
        const res = await new Visitor().request(route.method, route.path, { ...body, bearer });
        if (res.status !== 401) served.push(`${route.method} ${route.path}: ${res.status}`);
      }
    }
    expect(served).toEqual([]);
  });

  it('is not an administrator', async () => {
    for (const path of [
      '/v1/admin/users',
      '/v1/admin/stats',
      '/v1/admin/settings',
      '/v1/admin/signup/disposable-list',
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
      '/v1/admin/signup/disposable-list',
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
