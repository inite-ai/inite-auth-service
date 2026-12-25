import { randomBytes } from 'node:crypto';
import { closeDb, db } from './support/db';
import { mailUrl } from './support/env';
import { signedInPerson, unique } from './support/flows';
import { solvedChallenge, Visitor, type Reply } from './support/http';
import { CHALLENGE_SECRET_KEY, CHALLENGE_SITE_KEY } from './support/challenge-stub';
import type { SinkMessage } from './support/mail-sink';

afterAll(closeDb);

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 400));
const password = (): string => `E2e-${randomBytes(18).toString('base64url')}`;
const address = (): string => `person@${unique()}.e2e.test`;

async function mailsFor(email: string): Promise<SinkMessage[]> {
  const res = await fetch(`${mailUrl()}/messages?to=${encodeURIComponent(email)}`);
  return (await res.json()) as SinkMessage[];
}

/** Rows of a challenge event whose verifier said `verifier`; the row's reason is the closed one. */
async function events(event: string, verifier: string): Promise<Array<{ details: unknown }>> {
  const reason = event === 'challenge.failed' ? 'challenge_failed' : 'challenge_unavailable';
  for (let attempt = 0; attempt < 50; attempt++) {
    const rows = await db().securityEvent.findMany({
      where: { event, reason, details: { path: ['verifier'], equals: verifier } },
    });
    if (rows.length > 0) return rows;
    await new Promise((r) => setTimeout(r, 100));
  }
  return [];
}

/**
 * The suite's app runs with the challenge on for every door it can cover
 * (TURNSTILE_MODE=all) and the suite's own verifier, so every other file's
 * sign-ups and sign-ins already pass through the guard with a solved token.
 * Here: what a caller without one gets.
 */
describe('the challenge configuration the sign-in pages read', () => {
  it('says it is on, gives the public site key and the forms it covers, and never the secret', async () => {
    const res = await new Visitor().get('/v1/auth/challenge');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      enabled: true,
      provider: 'turnstile',
      siteKey: CHALLENGE_SITE_KEY,
      protects: ['signup', 'signin'],
    });
    expect(JSON.stringify(res.body)).not.toContain(CHALLENGE_SECRET_KEY);
  });
});

describe('a door asks for a solved challenge before it does anything', () => {
  const doors: Array<[string, string, (email: string) => unknown]> = [
    [
      'password sign-up',
      '/v1/auth/password/register',
      (email) => ({ email, password: password() }),
    ],
    ['sign-in link', '/v1/auth/email/send-magic-link', (email) => ({ email })],
    ['e-mail code', '/v1/auth/otp/request', (email) => ({ email })],
    ['password sign-in', '/v1/auth/password/login', (email) => ({ email, password: password() })],
    ['password-reset request', '/v1/auth/password/reset-request', (email) => ({ email })],
  ];

  it.each(doors)(
    '%s: no token and an unsolved token are a 403, and nothing is stored or mailed',
    async (_name, path, body) => {
      const email = address();
      const none = await new Visitor().post(path, { json: body(email), challenge: null });
      const unsolved = await new Visitor().post(path, {
        json: body(email),
        challenge: `unsolved-${unique()}`,
      });
      for (const res of [none, unsolved]) {
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({ error: 'challenge_failed' });
      }
      expect(await db().user.count({ where: { email } })).toBe(0);
      expect(await db().magicLink.count({ where: { email } })).toBe(0);
      await settle();
      expect(await mailsFor(email)).toHaveLength(0);
    },
  );

  it('a solved token opens the door once: the second request with it is refused', async () => {
    const token = solvedChallenge('signup');
    const first = await new Visitor().post('/v1/auth/password/register', {
      json: { email: address(), password: password() },
      challenge: token,
    });
    expect(first.status).toBe(201);
    const email = address();
    const second = await new Visitor().post('/v1/auth/password/register', {
      json: { email, password: password() },
      challenge: token,
    });
    expect(second.status).toBe(403);
    expect(await db().user.count({ where: { email } })).toBe(0);
    expect((await events('challenge.failed', 'timeout-or-duplicate')).length).toBeGreaterThan(0);
  });

  it('a token solved for one door does not open another', async () => {
    const email = address();
    const res = await new Visitor().post('/v1/auth/password/register', {
      json: { email, password: password() },
      challenge: solvedChallenge('login'),
    });
    expect(res.status).toBe(403);
    expect(await db().user.count({ where: { email } })).toBe(0);
    expect((await events('challenge.failed', 'action-mismatch')).length).toBeGreaterThan(0);
  });

  it('a verifier that is failing is a retryable 503, recorded, and nothing is created', async () => {
    const email = address();
    const down = await new Visitor().post('/v1/auth/password/register', {
      json: { email, password: password() },
      challenge: `e2e-down.${unique()}`,
    });
    expect(down.status).toBe(503);
    expect(down.body).toMatchObject({ error: 'challenge_unavailable' });
    expect(await db().user.count({ where: { email } })).toBe(0);
    const rows = await events('challenge.unavailable', 'http_500');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]?.details).toMatchObject({ letThrough: false, challengeAction: 'signup' });
  });

  it('the events hold the route and the codes, and no token', async () => {
    const marker = `unsolved-${unique()}`;
    await new Visitor().post('/v1/auth/otp/request', {
      json: { email: address() },
      challenge: marker,
    });
    await events('challenge.failed', 'invalid-input-response');
    const rows = await db().securityEvent.findMany({ where: { event: 'challenge.failed' } });
    const written = JSON.stringify(rows, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    );
    expect(written).not.toContain(marker);
    expect(written).toContain('/v1/auth/otp/request');
  });
});

describe('what is not a hosted form is never challenged', () => {
  const unchallenged = (res: Reply): void => {
    expect(res.status).not.toBe(403);
    expect(JSON.stringify(res.body)).not.toContain('challenge_');
  };

  it('the OAuth token, registration and device endpoints answer as OAuth does, with no token asked', async () => {
    const anybody = new Visitor();
    const token = await anybody.post('/v1/oauth/token', {
      form: { grant_type: 'client_credentials', client_id: 'no-such-client', client_secret: 'x' },
    });
    expect(token.body).toMatchObject({ error: expect.stringMatching(/^invalid_/) });
    unchallenged(token);
    unchallenged(
      await anybody.post('/v1/oauth/register', { json: { client_name: 'x', redirect_uris: [] } }),
    );
    unchallenged(
      await anybody.post('/v1/oauth/device/code', { form: { client_id: 'no-such-client' } }),
    );
  });

  it('the proof of a mailed link or code, and a signed-in person, carry no challenge', async () => {
    const visitor = new Visitor();
    // signedInPerson verifies the mailed link and signs in; its verify call sends no token.
    const who = await signedInPerson(visitor);
    const me = await visitor.get('/v1/auth/identity/me', { bearer: who.accessToken });
    expect(me.status).toBe(200);
    unchallenged(
      await new Visitor().post('/v1/auth/otp/verify', {
        json: { email: who.email, code: '000000' },
      }),
    );
    unchallenged(
      await new Visitor().post('/v1/auth/email/verify', { json: { token: 'no-such-link' } }),
    );
  });
});
