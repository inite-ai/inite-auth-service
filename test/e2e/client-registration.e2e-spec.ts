import { closeDb, db } from './support/db';
import { REDIRECT_URI, RESOURCE } from './support/flows';
import { claims, Visitor } from './support/http';

const REGISTER = '/v1/oauth/register';
const TOKEN = '/v1/oauth/token';

afterAll(closeDb);

describe('dynamic client registration (RFC 7591)', () => {
  it('registers a public client with no secret, and stores what it answered', async () => {
    const res = await new Visitor().post(REGISTER, {
      json: {
        client_name: 'E2E public',
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: 'none',
      },
    });
    expect(res.status).toBe(201);
    expect(res.body.client_id).toMatch(/^dcr_/);
    expect(res.body.client_secret).toBeUndefined();
    expect(res.body.token_endpoint_auth_method).toBe('none');
    expect(res.body.grant_types).toEqual(['authorization_code', 'refresh_token']);

    const row = await db().oAuthClient.findUniqueOrThrow({
      where: { clientId: res.body.client_id },
    });
    expect(row.isPublic).toBe(true);
    expect(row.firstParty).toBe(false);
    expect(row.redirectUris).toEqual([REDIRECT_URI]);
  });

  it('registers a confidential client whose secret works, and only that secret', async () => {
    const visitor = new Visitor();
    const res = await visitor.post(REGISTER, {
      json: {
        client_name: 'E2E machine',
        grant_types: ['client_credentials'],
        token_endpoint_auth_method: 'client_secret_post',
      },
    });
    expect(res.status).toBe(201);
    const { client_id: clientId, client_secret: secret } = res.body as Record<string, string>;
    expect(secret).toEqual(expect.any(String));

    // Stored as a hash, never as issued.
    const row = await db().oAuthClient.findUniqueOrThrow({ where: { clientId } });
    expect(row.clientSecretHash).not.toContain(secret);

    const form = { grant_type: 'client_credentials', client_id: clientId, resource: RESOURCE };
    const good = await visitor.post(TOKEN, { form: { ...form, client_secret: secret } });
    expect(good.status).toBe(200);
    expect(good.body.refresh_token).toBeUndefined();
    const access = claims(good.body.access_token as string);
    expect(access.client_id).toBe(clientId);
    expect(access.userId).toBeUndefined();
    expect(access.email).toBeUndefined();

    const bad = await visitor.post(TOKEN, { form: { ...form, client_secret: `${secret}x` } });
    expect(bad.status).toBe(401);
    expect(bad.body.error).toBe('invalid_client');
    const none = await visitor.post(TOKEN, { form });
    expect(none.status).toBe(401);
  });

  it('refuses grants and shapes it does not hand out', async () => {
    const visitor = new Visitor();
    const refusals: Array<Record<string, unknown>> = [
      // The device and token-exchange grants are provisioned by an operator.
      {
        grant_types: ['urn:ietf:params:oauth:grant-type:device_code'],
        token_endpoint_auth_method: 'none',
      },
      { grant_types: ['urn:ietf:params:oauth:grant-type:token-exchange'] },
      // A machine grant needs a client that can keep a secret.
      { grant_types: ['client_credentials'], token_endpoint_auth_method: 'none' },
      // A code has to have somewhere registered to go.
      { grant_types: ['authorization_code'] },
    ];
    for (const json of refusals) {
      const res = await visitor.post(REGISTER, { json });
      expect(res.status).toBe(400);
      expect(res.body.client_id).toBeUndefined();
    }
  });

  it('cannot register itself as a first-party client', async () => {
    const res = await new Visitor().post(REGISTER, {
      json: { redirect_uris: [REDIRECT_URI], first_party: true, firstParty: true },
    });
    if (res.status === 201) {
      const row = await db().oAuthClient.findUniqueOrThrow({
        where: { clientId: res.body.client_id },
      });
      expect(row.firstParty).toBe(false);
    } else {
      expect(res.status).toBe(400);
    }
  });
});
