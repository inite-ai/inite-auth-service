import { closeDb, db } from './support/db';
import { ISSUER } from './support/env';
import {
  authorize,
  authorizeQuery,
  exchangeCode,
  login,
  pkce,
  refresh,
  register,
  registerPublicClient,
  REDIRECT_URI,
  RESOURCE,
  signedInPerson,
  tokensForNewPerson,
  verifyEmail,
} from './support/flows';
import { claims, Visitor } from './support/http';

afterAll(closeDb);

describe('password sign-up to a token pair', () => {
  it('holds an unverified account at this server, then issues tokens once the mailed link is followed', async () => {
    const visitor = new Visitor();
    const person = await register(visitor);
    const clientId = await registerPublicClient(visitor);

    // Signed in here, but nothing an application could use.
    const early = claims(await login(visitor, person));
    expect(early.email_verified).toBe(false);
    const refused = await authorize(visitor, clientId, pkce());
    expect(refused.code).toBeNull();
    expect(refused.last.status).toBe(403);
    expect(refused.last.body.error).toBe('access_denied');
    expect(await db().authorizationCode.count({ where: { userId: person.userId } })).toBe(0);
    expect(await db().refreshToken.count({ where: { userId: person.userId } })).toBe(0);

    const verified = await verifyEmail(visitor, person.email);
    expect(verified.status).toBeLessThan(300);
    const row = await db().user.findUniqueOrThrow({ where: { id: person.userId } });
    expect(row.emailVerified).toBe(true);

    await login(visitor, person);
    const proof = pkce();
    const { code } = await authorize(visitor, clientId, proof);
    expect(code).toEqual(expect.any(String));
    const res = await exchangeCode(visitor, { clientId, code: code!, verifier: proof.verifier });
    expect(res.status).toBe(200);
    expect(res.body.token_type).toBe('Bearer');
    expect(res.body.refresh_token).toEqual(expect.any(String));

    const access = claims(res.body.access_token as string);
    expect(access.iss).toBe(ISSUER);
    expect(access.aud).toBe(RESOURCE);
    expect(access.client_id).toBe(clientId);
    expect(access.email_verified).toBe(true);
    expect(access.sub).toMatch(/^did:/);
  });

  it('does not create an unverified account a second time or sign it in without the password', async () => {
    const visitor = new Visitor();
    const person = await register(visitor);
    const again = await visitor.post('/v1/auth/password/register', {
      json: { email: person.email, password: `${person.password}-other` },
    });
    // Answered like a first sign-up (mail-verification.e2e-spec.ts); the
    // account is still the one account, with the first password.
    expect(again.status).toBe(201);
    expect(await db().user.count({ where: { email: person.email } })).toBe(1);
    const other = await new Visitor().post('/v1/auth/password/login', {
      json: { email: person.email, password: `${person.password}-other` },
    });
    expect(other.status).toBe(401);
    const wrong = await new Visitor().post('/v1/auth/password/login', {
      json: { email: person.email, password: `${person.password}-wrong` },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.access_token).toBeUndefined();
  });
});

/**
 * The clock moves past the reuse grace (REFRESH_REUSE_GRACE, 30 s by default):
 * the rows of this person's rotated tokens are made a few minutes older.
 */
async function letTheGracePass(userId: string): Promise<void> {
  const rotated = await db().refreshToken.findMany({ where: { userId, revokedAt: { not: null } } });
  for (const row of rotated) {
    const earlier = (d: Date | null) => (d ? new Date(d.getTime() - 5 * 60_000) : d);
    await db().refreshToken.update({
      where: { id: row.id },
      data: { revokedAt: earlier(row.revokedAt), graceReplayUntil: earlier(row.graceReplayUntil) },
    });
  }
}

describe('refresh tokens', () => {
  const live = (userId: string, clientId: string): Promise<number> =>
    db().refreshToken.count({ where: { userId, clientId, revokedAt: null } });

  it('rotates on every use', async () => {
    const t = await tokensForNewPerson();
    const next = await refresh(t.visitor, t.clientId, t.refresh_token);
    expect(next.status).toBe(200);
    expect(next.body.refresh_token).toEqual(expect.any(String));
    expect(next.body.refresh_token).not.toBe(t.refresh_token);
    expect(await live(t.person.userId, t.clientId)).toBe(1);
  });

  it('answers a concurrent retry with the same pair, never a second session', async () => {
    const t = await tokensForNewPerson();
    const next = await refresh(t.visitor, t.clientId, t.refresh_token);
    const retry = await refresh(t.visitor, t.clientId, t.refresh_token);
    expect(retry.status).toBe(200);
    expect(retry.body.refresh_token).toBe(next.body.refresh_token);
    expect(await live(t.person.userId, t.clientId)).toBe(1);
  });

  it('revokes the whole family when a token rotated away is presented again', async () => {
    const t = await tokensForNewPerson();
    const next = await refresh(t.visitor, t.clientId, t.refresh_token);
    expect(next.status).toBe(200);
    await letTheGracePass(t.person.userId);

    const replay = await refresh(t.visitor, t.clientId, t.refresh_token);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe('invalid_grant');
    expect(replay.body.refresh_token).toBeUndefined();

    // The token the rightful holder has is dead too: both sides sign in again.
    const newest = await refresh(t.visitor, t.clientId, next.body.refresh_token as string);
    expect(newest.status).toBe(400);
    expect(newest.body.error).toBe('invalid_grant');
    expect(await live(t.person.userId, t.clientId)).toBe(0);
  });

  it('refuses a refresh token presented by another client', async () => {
    const t = await tokensForNewPerson();
    const otherClient = await registerPublicClient(new Visitor());
    const res = await refresh(new Visitor(), otherClient, t.refresh_token);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.access_token).toBeUndefined();
  });
});

describe('authorization code', () => {
  async function codeFor(): Promise<{
    visitor: Visitor;
    clientId: string;
    code: string;
    verifier: string;
  }> {
    const visitor = new Visitor();
    await signedInPerson(visitor);
    const clientId = await registerPublicClient(visitor);
    const proof = pkce();
    const { code } = await authorize(visitor, clientId, proof);
    return { visitor, clientId, code: code!, verifier: proof.verifier };
  }

  it('is refused the second time', async () => {
    const c = await codeFor();
    const first = await exchangeCode(c.visitor, c);
    expect(first.status).toBe(200);
    const replay = await exchangeCode(c.visitor, c);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe('invalid_grant');
    expect(replay.body.access_token).toBeUndefined();
  });

  it('is refused with another redirect URI than the one it was issued for', async () => {
    const c = await codeFor();
    const res = await exchangeCode(c.visitor, { ...c, redirectUri: 'https://app.e2e.test/other' });
    expect(res.status).toBe(400);
    expect(res.body.access_token).toBeUndefined();
  });

  it('is refused without the PKCE verifier, and with a wrong one', async () => {
    const missing = await codeFor();
    const none = await exchangeCode(missing.visitor, { ...missing, verifier: undefined });
    expect(none.status).toBe(400);
    expect(none.body.access_token).toBeUndefined();

    const wrong = await codeFor();
    const bad = await exchangeCode(wrong.visitor, { ...wrong, verifier: pkce().verifier });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_grant');
    expect(bad.body.access_token).toBeUndefined();
  });
});

describe('/authorize', () => {
  let visitor: Visitor;
  let clientId: string;

  beforeAll(async () => {
    visitor = new Visitor();
    await signedInPerson(visitor);
    clientId = await registerPublicClient(visitor);
  });

  /** Refused on the spot: no redirect anywhere, so nothing reaches the address asked for. */
  async function refusedInPlace(query: Record<string, string | undefined>): Promise<void> {
    const res = await visitor.get('/v1/oauth/authorize', { query });
    expect(res.status).toBe(400);
    expect(res.location).toBeNull();
  }

  it('refuses a redirect URI the client did not register, without redirecting to it', async () => {
    await refusedInPlace({
      ...authorizeQuery(clientId, pkce()),
      redirect_uri: 'https://elsewhere.e2e.test/callback',
    });
    await refusedInPlace({
      ...authorizeQuery(clientId, pkce()),
      redirect_uri: `${REDIRECT_URI}/../other`,
    });
  });

  it('issues no code without a PKCE challenge, or with the plain method', async () => {
    for (const change of [{ code_challenge: undefined }, { code_challenge_method: 'plain' }]) {
      const res = await visitor.get('/v1/oauth/authorize', {
        query: { ...authorizeQuery(clientId, pkce()), ...change },
      });
      expect(res.location?.searchParams.get('code') ?? null).toBeNull();
      expect(
        res.status === 400 || res.location?.searchParams.get('error') === 'invalid_request',
      ).toBe(true);
    }
  });

  it('has no route beside the consent endpoints that turns a session into a code', async () => {
    const proof = pkce();
    const code = await visitor.post('/v1/oauth/create-code', {
      json: { clientId, redirectUri: REDIRECT_URI, codeChallenge: proof.challenge },
    });
    expect(code.status).toBe(404);
    expect(code.body.code).toBeUndefined();
    const check = await visitor.get('/v1/oauth/consent-check', { query: { client_id: clientId } });
    expect(check.status).toBe(404);
  });

  it('sends a visitor with no session to the login screen, not to the client', async () => {
    const res = await new Visitor().get('/v1/oauth/authorize', {
      query: authorizeQuery(clientId, pkce()),
    });
    expect(res.status).toBe(302);
    expect(res.location?.href.startsWith(REDIRECT_URI)).toBe(false);
    expect(res.location?.searchParams.get('code') ?? null).toBeNull();
  });
});
