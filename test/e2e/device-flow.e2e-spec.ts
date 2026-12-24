import { closeDb, db } from './support/db';
import { login, register, RESOURCE, signedInPerson, unique } from './support/flows';
import { claims, Visitor, type Reply } from './support/http';

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

afterAll(closeDb);

describe('device authorization grant', () => {
  let clientId: string;

  beforeAll(async () => {
    // Operators provision device clients; open registration withholds the grant.
    clientId = `e2e-device-${unique()}`;
    await db().oAuthClient.create({
      data: {
        clientId,
        clientSecretHash: 'no-secret-public-client',
        name: 'E2E device',
        redirectUris: [],
        allowedScopes: ['openid', 'profile', 'email'],
        allowedGrants: [DEVICE_GRANT, 'refresh_token'],
        isPublic: true,
        tokenEndpointAuthMethod: 'none',
      },
    });
  });

  const start = (device: Visitor): Promise<Reply> =>
    device.post('/v1/oauth/device_authorization', {
      form: { client_id: clientId, scope: 'openid profile', resource: RESOURCE },
    });

  const poll = (device: Visitor, deviceCode: string): Promise<Reply> =>
    device.post('/v1/oauth/token', {
      form: { grant_type: DEVICE_GRANT, client_id: clientId, device_code: deviceCode },
    });

  it('issues tokens to the device once a signed-in person approves its code', async () => {
    const device = new Visitor();
    const started = await start(device);
    expect(started.status).toBeLessThan(300);
    expect(started.body.user_code).toEqual(expect.any(String));

    const person = new Visitor();
    const who = await signedInPerson(person);
    const shown = await person.get('/v1/oauth/device', {
      query: { user_code: started.body.user_code },
    });
    expect(shown.body.client_id).toBe(clientId);
    expect(shown.body.status).toBe('pending');
    const approved = await person.post('/v1/oauth/device/approve', {
      json: { user_code: started.body.user_code, decision: 'approve' },
    });
    expect(approved.body.status).toBe('approved');

    const res = await poll(device, started.body.device_code as string);
    expect(res.status).toBe(200);
    const access = claims(res.body.access_token as string);
    expect(access.userId).toBe(who.userId);
    expect(access.client_id).toBe(clientId);
    expect(access.aud).toBe(RESOURCE);

    // The device code is spent.
    const again = await poll(device, started.body.device_code as string);
    expect(again.status).toBe(400);
    expect(again.body.access_token).toBeUndefined();
  });

  it('gives the device nothing while the code is pending', async () => {
    const device = new Visitor();
    const started = await start(device);
    const res = await poll(device, started.body.device_code as string);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('authorization_pending');
    expect(res.body.access_token).toBeUndefined();
  });

  it('approves nothing for a user code that was never issued', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    await signedInPerson(person);

    const wrong = await person.post('/v1/oauth/device/approve', {
      json: { user_code: 'ZZZZ-ZZZZ', decision: 'approve' },
    });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    const lookup = await person.get('/v1/oauth/device', { query: { user_code: 'ZZZZ-ZZZZ' } });
    expect(lookup.status).toBe(400);

    const res = await poll(device, started.body.device_code as string);
    expect(res.body.error).toBe('authorization_pending');
  });

  it('needs a signed-in person to approve', async () => {
    const started = await start(new Visitor());
    const res = await new Visitor().post('/v1/oauth/device/approve', {
      json: { user_code: started.body.user_code, decision: 'approve' },
    });
    expect(res.status).toBe(401);
  });

  it('is not approved by an account whose e-mail is not verified', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    await login(person, await register(person));

    const res = await person.post('/v1/oauth/device/approve', {
      json: { user_code: started.body.user_code, decision: 'approve' },
    });
    expect(res.status).toBe(403);
    const polled = await poll(device, started.body.device_code as string);
    expect(polled.body.error).toBe('authorization_pending');
  });

  it('gives the device access_denied after the person says no', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    await signedInPerson(person);
    await person.post('/v1/oauth/device/approve', {
      json: { user_code: started.body.user_code, decision: 'deny' },
    });
    const res = await poll(device, started.body.device_code as string);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('access_denied');
  });
});
