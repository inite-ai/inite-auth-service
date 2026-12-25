import { closeDb, db } from './support/db';
import {
  authorize,
  exchangeCode,
  login,
  pkce,
  REDIRECT_URI,
  refresh,
  register,
  RESOURCE,
  signedInPerson,
  unique,
} from './support/flows';
import { claims, Visitor, type Reply } from './support/http';

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const SCOPE = 'openid profile email offline_access';
afterAll(closeDb);

/**
 * The device grant asks the account the questions the authorization endpoint
 * asks: one client holds both grants here, and each account is put to both.
 */
describe('device approval applies the account checks of the authorization endpoint', () => {
  let clientId: string;

  beforeAll(async () => {
    clientId = `e2e-both-${unique()}`;
    await db().oAuthClient.create({
      data: {
        clientId,
        clientSecretHash: 'no-secret-public-client',
        name: 'E2E device and browser',
        redirectUris: [REDIRECT_URI],
        allowedScopes: SCOPE.split(' '),
        allowedGrants: [DEVICE_GRANT, 'authorization_code', 'refresh_token'],
        isPublic: true,
        tokenEndpointAuthMethod: 'none',
      },
    });
  });

  const start = async (device: Visitor): Promise<{ deviceCode: string; userCode: string }> => {
    const res = await device.post('/v1/oauth/device_authorization', {
      form: { client_id: clientId, scope: SCOPE, resource: RESOURCE },
    });
    expect(res.status).toBeLessThan(300);
    return { deviceCode: res.body.device_code as string, userCode: res.body.user_code as string };
  };

  const poll = (device: Visitor, deviceCode: string): Promise<Reply> =>
    device.post('/v1/oauth/token', {
      form: { grant_type: DEVICE_GRANT, client_id: clientId, device_code: deviceCode },
    });

  const shownTo = (person: Visitor, userCode: string): Promise<Reply> =>
    person.post('/v1/oauth/device/request', { json: { user_code: userCode } });

  const approve = (person: Visitor, ticket: unknown): Promise<Reply> =>
    person.post('/v1/oauth/device/approve', { json: { ticket, decision: 'approve' } });

  /** The browser path for the same account and client, down to the token pair. */
  const byBrowser = async (person: Visitor): Promise<Reply> => {
    const proof = pkce();
    const { code, last } = await authorize(person, clientId, proof);
    if (!code) return last;
    return exchangeCode(person, { clientId, code, verifier: proof.verifier });
  };

  /**
   * What the approval route recorded about this account: a refused device
   * approval is `device.refused` for the person who was signed in
   * (security-events/attempt-routes.ts), and the only device route this
   * account was refused at here.
   */
  const refusals = async (userId: string): Promise<Array<{ reason: string | null }>> => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const rows = await db().securityEvent.findMany({
        where: { event: 'device.refused', subjectUserId: userId },
      });
      if (rows.length > 0) return rows;
      await new Promise((r) => setTimeout(r, 100));
    }
    return [];
  };

  const grantRows = (userId: string): Promise<number> => db().refreshToken.count({ where: { userId } });

  it('refuses an account whose e-mail is not verified on both paths, and records it', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    const who = await register(person);
    await login(person, who);

    const browser = await byBrowser(person);
    expect(browser.status).toBe(403);
    expect(browser.body.error).toBe('access_denied');

    const shown = await shownTo(person, started.userCode);
    const res = await approve(person, shown.body.ticket);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('access_denied');
    expect(res.body.error_description).toBe('The e-mail address must be verified first');

    const row = await db().deviceAuthorization.findUniqueOrThrow({ where: { userCode: started.userCode } });
    expect(row.status).toBe('pending');
    expect(row.userId).toBeNull();
    const polled = await poll(device, started.deviceCode);
    expect(polled.status).toBe(400);
    expect(polled.body.error).toBe('authorization_pending');
    expect(polled.body.access_token).toBeUndefined();
    expect(await grantRows(who.userId)).toBe(0);

    const recorded = await refusals(who.userId);
    expect(recorded.length).toBeGreaterThan(0);
    expect(recorded[0]!.reason).toBe('access_denied');
  });

  it('refuses at the token endpoint when the approval is already stored for an unverified account', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    const who = await register(person);
    // The approval step is stepped over: the row says approved, as if the check there had not run.
    await db().deviceAuthorization.update({
      where: { userCode: started.userCode },
      data: { status: 'approved', userId: who.userId },
    });

    const polled = await poll(device, started.deviceCode);
    expect(polled.status).toBe(400);
    expect(polled.body.error).toBe('access_denied');
    expect(polled.body.access_token).toBeUndefined();
    expect(polled.body.refresh_token).toBeUndefined();
    expect(await grantRows(who.userId)).toBe(0);
  });

  it('refuses a disabled account on both paths, even with a session that outlived the change', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    const who = await signedInPerson(person);
    const shown = await shownTo(person, started.userCode);
    expect(shown.status).toBe(200);
    // Set on the row alone, so the browser session is still in the store.
    await db().user.update({ where: { id: who.userId }, data: { disabledAt: new Date() } });

    const browser = await byBrowser(person);
    expect(browser.body.access_token).toBeUndefined();
    expect(browser.status).toBeGreaterThanOrEqual(400);

    const res = await approve(person, shown.body.ticket);
    expect(res.status).toBe(401);
    expect((await shownTo(person, started.userCode)).status).toBe(401);
    const row = await db().deviceAuthorization.findUniqueOrThrow({ where: { userCode: started.userCode } });
    expect(row.status).toBe('pending');
    const polled = await poll(device, started.deviceCode);
    expect(polled.body.error).toBe('authorization_pending');
    expect(await grantRows(who.userId)).toBe(0);
  });

  it('issues nothing to an account disabled between the approval and the poll', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    const who = await signedInPerson(person);
    const shown = await shownTo(person, started.userCode);
    expect((await approve(person, shown.body.ticket)).body.status).toBe('approved');

    await db().user.update({ where: { id: who.userId }, data: { disabledAt: new Date() } });

    const polled = await poll(device, started.deviceCode);
    expect(polled.status).toBe(400);
    expect(polled.body.error).toBe('invalid_grant');
    expect(polled.body.access_token).toBeUndefined();
    expect(polled.body.refresh_token).toBeUndefined();
    expect(await grantRows(who.userId)).toBe(0);
    // The approval is spent: enabling the account later does not revive it.
    await db().user.update({ where: { id: who.userId }, data: { disabledAt: null } });
    const again = await poll(device, started.deviceCode);
    expect(again.status).toBe(400);
    expect(again.body.access_token).toBeUndefined();
  });

  it('refuses the refresh of a device grant once the account is disabled', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    const who = await signedInPerson(person);
    const shown = await shownTo(person, started.userCode);
    await approve(person, shown.body.ticket);
    const issued = await poll(device, started.deviceCode);
    expect(issued.status).toBe(200);

    await db().user.update({ where: { id: who.userId }, data: { disabledAt: new Date() } });
    const refreshed = await refresh(device, clientId, issued.body.refresh_token as string);
    expect(refreshed.status).toBe(400);
    expect(refreshed.body.access_token).toBeUndefined();
  });

  /** What a token says about who it is for and what it may do, less what differs per issuance. */
  const grantOf = (reply: Reply): Record<string, unknown> => {
    const { iat: _iat, exp: _exp, jti: _jti, auth_time: _authTime, ...rest } = claims(reply.body.access_token as string);
    return { ...rest, grantedScope: reply.body.scope };
  };

  it('gives a verified account with no organisation the same token on both paths', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    const who = await signedInPerson(person);
    expect(await db().membership.count({ where: { userId: who.userId } })).toBe(0);

    const browser = await byBrowser(person);
    expect(browser.status).toBe(200);

    const shown = await shownTo(person, started.userCode);
    expect((await approve(person, shown.body.ticket)).body.status).toBe('approved');
    const byDevice = await poll(device, started.deviceCode);
    expect(byDevice.status).toBe(200);

    expect(claims(byDevice.body.access_token as string).userId).toBe(who.userId);
    expect(grantOf(byDevice)).toEqual(grantOf(browser));
  });

  it('gives an ordinary member of an organisation the same token on both paths', async () => {
    const device = new Visitor();
    const started = await start(device);
    const person = new Visitor();
    const who = await signedInPerson(person);
    const id = unique();
    const org = await db().organization.create({
      data: { companyId: `co_e2e_${id}`, slug: `e2e-${id}`, name: 'E2E organisation' },
    });
    await db().membership.create({
      data: { userId: who.userId, organizationId: org.id, role: 'member', status: 'active' },
    });

    const browser = await byBrowser(person);
    expect(browser.status).toBe(200);

    const shown = await shownTo(person, started.userCode);
    expect((await approve(person, shown.body.ticket)).body.status).toBe('approved');
    const byDevice = await poll(device, started.deviceCode);
    expect(byDevice.status).toBe(200);
    expect(byDevice.body.refresh_token).toEqual(expect.any(String));

    const access = claims(byDevice.body.access_token as string);
    expect(access.userId).toBe(who.userId);
    expect(access.aud).toBe(RESOURCE);
    expect(grantOf(byDevice)).toEqual(grantOf(browser));

    const refreshed = await refresh(device, clientId, byDevice.body.refresh_token as string);
    expect(refreshed.status).toBe(200);
  });
});
