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

  /** The device page: the code is put to the server, which answers with what to show and a ticket. */
  const shownTo = (person: Visitor, userCode: unknown): Promise<Reply> =>
    person.post('/v1/oauth/device/request', { json: { user_code: userCode } });

  const answer = (person: Visitor, ticket: unknown, decision: 'approve' | 'deny'): Promise<Reply> =>
    person.post('/v1/oauth/device/approve', { json: { ticket, decision } });

  it('issues tokens to the device once a signed-in person approves its code', async () => {
    const device = new Visitor();
    const started = await start(device);
    expect(started.status).toBeLessThan(300);
    expect(started.body.user_code).toEqual(expect.any(String));

    const person = new Visitor();
    const who = await signedInPerson(person);
    const shown = await shownTo(person, started.body.user_code);
    expect(shown.status).toBe(200);
    expect(shown.body.client_id).toBe(clientId);
    expect(shown.body.client_name).toBe('E2E device');
    expect(shown.body.scope).toBe('openid profile');
    expect(shown.body.user_code).toBe(started.body.user_code);
    expect(shown.body.status).toBe('pending');
    const approved = await answer(person, shown.body.ticket, 'approve');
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

    const wrong = await shownTo(person, 'ZZZZ-ZZZZ');
    expect(wrong.status).toBe(400);
    expect(wrong.body.ticket).toBeUndefined();
    const lookup = await person.get('/v1/oauth/device', { query: { user_code: 'ZZZZ-ZZZZ' } });
    expect(lookup.status).toBe(400);

    const res = await poll(device, started.body.device_code as string);
    expect(res.body.error).toBe('authorization_pending');
  });

  it('needs a signed-in person to approve', async () => {
    const started = await start(new Visitor());
    const res = await shownTo(new Visitor(), started.body.user_code);
    expect(res.status).toBe(401);
  });

  it('is not approved with a bearer token and no browser session', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    const who = await signedInPerson(person);

    // The token alone, from a client that holds no session cookie.
    const tokenOnly = new Visitor();
    const asked = await tokenOnly.post('/v1/oauth/device/request', {
      bearer: who.accessToken,
      json: { user_code: started.body.user_code },
    });
    expect(asked.status).toBe(401);
    expect(asked.body.ticket).toBeUndefined();

    // Nor does it answer a ticket the browser was given, or a bare user code.
    const shown = await shownTo(person, started.body.user_code);
    const stolen = await tokenOnly.post('/v1/oauth/device/approve', {
      bearer: who.accessToken,
      json: { ticket: shown.body.ticket, decision: 'approve' },
    });
    expect(stolen.status).toBe(401);
    const bare = await person.post('/v1/oauth/device/approve', {
      json: { user_code: started.body.user_code, decision: 'approve' },
    });
    expect(bare.status).toBe(400);

    const res = await poll(device, started.body.device_code as string);
    expect(res.body.error).toBe('authorization_pending');
  });

  it('is not approved with a ticket another signed-in browser was given', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    await signedInPerson(person);
    const other = new Visitor();
    await signedInPerson(other);

    const shown = await shownTo(person, started.body.user_code);
    const res = await answer(other, shown.body.ticket, 'approve');
    expect(res.status).toBe(400);
    // Spent by the attempt.
    expect((await answer(person, shown.body.ticket, 'approve')).status).toBe(400);
    const polled = await poll(device, started.body.device_code as string);
    expect(polled.body.error).toBe('authorization_pending');
  });

  it('is not approved by an account whose e-mail is not verified', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    await login(person, await register(person));

    const shown = await shownTo(person, started.body.user_code);
    const res = await answer(person, shown.body.ticket, 'approve');
    expect(res.status).toBe(403);
    const polled = await poll(device, started.body.device_code as string);
    expect(polled.body.error).toBe('authorization_pending');
  });

  it('gives the device access_denied after the person says no', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    await signedInPerson(person);
    const shown = await shownTo(person, started.body.user_code);
    await answer(person, shown.body.ticket, 'deny');
    const res = await poll(device, started.body.device_code as string);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('access_denied');
  });
});
