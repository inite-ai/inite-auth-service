import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { closeDb, db } from './support/db';
import { baseUrl } from './support/env';
import { signedInPerson, unique } from './support/flows';
import { claims, Visitor } from './support/http';

afterAll(closeDb);

/**
 * The scrape as the scraper makes it: straight to the application, with no
 * proxy in between (a Visitor always arrives with a forwarded address, as
 * through the proxy).
 */
function scrape(bearer?: string): Promise<Response> {
  return fetch(new URL('/metrics', baseUrl()), {
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
  });
}

describe('GET /metrics', () => {
  const secret = randomBytes(24).toString('hex');

  async function machineToken(marked: boolean): Promise<string | undefined> {
    const clientId = `inite-e2e-monitoring-${unique()}`;
    await db().oAuthClient.create({
      data: {
        clientId,
        clientSecretHash: await bcrypt.hash(secret, 4),
        name: 'E2E monitoring',
        redirectUris: [],
        allowedScopes: ['metrics:read'],
        allowedGrants: ['client_credentials'],
        firstParty: true,
        machineOperator: marked,
      },
    });
    const res = await new Visitor().post('/v1/oauth/token', {
      form: {
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: secret,
        scope: 'metrics:read',
      },
    });
    return res.body?.access_token as string | undefined;
  }

  it('is answered to a marked machine client holding metrics:read', async () => {
    const token = await machineToken(true);
    expect(String(claims(token!).scope).split(' ')).toContain('metrics:read');
    const res = await scrape(token);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toMatch(/^# (HELP|TYPE) /m);
  });

  it('is not answered without a token, on the container network either', async () => {
    const res = await scrape();
    expect(res.status).toBe(401);
    expect(await res.text()).not.toMatch(/^# (HELP|TYPE) /m);
  });

  it('is not answered to a client that was not marked: it is issued no such scope', async () => {
    const token = await machineToken(false);
    if (token) {
      expect(String(claims(token).scope ?? '').split(' ')).not.toContain('metrics:read');
      expect((await scrape(token)).status).toBe(403);
    }
  });

  it('is not answered to a person', async () => {
    const person = await signedInPerson(new Visitor());
    expect((await scrape(person.accessToken)).status).toBe(403);
  });

  it('does not exist for a request that came through the proxy, token or not', async () => {
    const token = await machineToken(true);
    const res = await new Visitor().get('/metrics', { bearer: token });
    expect(res.status).toBe(404);
  });
});
