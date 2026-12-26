import * as speakeasy from 'speakeasy';
import { closeDb, db } from './support/db';
import {
  authorize,
  authorizeQuery,
  exchangeCode,
  pkce,
  registerPublicClient,
  signedInPerson,
  type Person,
} from './support/flows';
import { claims, Visitor, type Reply } from './support/http';

afterAll(closeDb);

type Enrolled = Person & { secret: string; backupCodes: string[]; code: () => string };

const codeAt = (secret: string, steps: number): string =>
  speakeasy.totp({ secret, encoding: 'base32', time: Date.now() / 1000 + steps * 30 });

/**
 * A person with two-factor on: the secret of their authenticator and their
 * backup codes. An authenticator code is taken once and none older than the
 * last taken, so `code()` gives the codes of successive time steps, starting
 * after the one that turned two-factor on; the server accepts two steps
 * either side of now.
 */
async function personWithTwoFactor(): Promise<Enrolled> {
  const visitor = new Visitor();
  const who = await signedInPerson(visitor);
  const bearer = who.accessToken;
  const setup = await visitor.post('/v1/auth/identity/2fa/setup', { bearer, json: {} });
  const secret = setup.body.secret as string;
  let step = -1;
  const code = (): string => {
    if (step > 2) throw new Error('no unused authenticator code left in the accepted window');
    return codeAt(secret, step++);
  };
  const enabled = await visitor.post('/v1/auth/identity/2fa/enable', {
    bearer,
    json: { code: code() },
  });
  if (enabled.status >= 300) throw new Error(`enable: ${enabled.status}`);
  return { ...who, secret, backupCodes: enabled.body.backupCodes as string[], code };
}

/** Six digits no step near now shows. */
function wrongCode(secret: string): string {
  const shown = [-3, -2, -1, 0, 1, 2, 3].map((steps) => codeAt(secret, steps));
  let n = 0;
  while (shown.includes(String(n).padStart(6, '0'))) n += 1;
  return String(n).padStart(6, '0');
}

const firstFactor = (visitor: Visitor, who: Person): Promise<Reply> =>
  visitor.post('/v1/auth/password/login', { json: { email: who.email, password: who.password } });
const secondStep = (visitor: Visitor, code: string): Promise<Reply> =>
  visitor.post('/v1/auth/second-step', { json: { code } });
const signedIn = async (visitor: Visitor): Promise<boolean> =>
  (await visitor.get('/v1/auth/session/me')).body.authenticated === true;

/**
 * Two-factor is asked for at sign-in. The password of such an account gets
 * no session and no token: it leaves a pending step in that browser, which
 * a code of the authenticator app or a backup code completes, once.
 */
describe('sign-in of an account with two-factor on', () => {
  it('asks for the second step after the password, and signs in only with the code', async () => {
    const who = await personWithTwoFactor();
    const visitor = new Visitor();

    const first = await firstFactor(visitor, who);
    expect(first.status).toBeLessThan(300);
    expect(first.body).toEqual({ mfa_required: true });
    expect(await signedIn(visitor)).toBe(false);
    expect((await visitor.get('/v1/auth/second-step')).body).toMatchObject({ pending: true });

    // Another browser has no pending step, whatever code it holds.
    const code = who.code();
    const elsewhere = new Visitor();
    expect((await elsewhere.get('/v1/auth/second-step')).body).toEqual({ pending: false });
    expect((await secondStep(elsewhere, code)).status).toBe(401);

    const wrong = await secondStep(visitor, wrongCode(who.secret));
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe('invalid_code');
    expect(await signedIn(visitor)).toBe(false);

    const done = await secondStep(visitor, code);
    expect(done.status).toBe(200);
    expect(claims(done.body.access_token as string).userId).toBe(done.body.user.id);
    expect(await signedIn(visitor)).toBe(true);
    // Used once: the step is gone with the session it lived in.
    expect((await visitor.get('/v1/auth/second-step')).body).toEqual({ pending: false });

    // The same authenticator code does not complete another sign-in.
    const again = new Visitor();
    expect((await firstFactor(again, who)).body).toEqual({ mfa_required: true });
    expect((await secondStep(again, code)).status).toBe(400);
    expect(await signedIn(again)).toBe(false);

    // A backup code does, and is spent by it.
    const backup = who.backupCodes[0]!;
    expect((await secondStep(again, backup)).status).toBe(200);
    expect(await signedIn(again)).toBe(true);
    const row = await db().user.findUniqueOrThrow({ where: { email: who.email } });
    expect((row.metadata as { backupCodes: string[] }).backupCodes).toHaveLength(
      who.backupCodes.length - 1,
    );

    // Spent: it does not complete the next sign-in.
    const third = new Visitor();
    expect((await firstFactor(third, who)).body).toEqual({ mfa_required: true });
    const spent = await secondStep(third, backup);
    expect(spent.status).toBe(400);
    expect(spent.body.code).toBe('invalid_code');
    expect(await signedIn(third)).toBe(false);
  });

  it('an OAuth request goes on only after the second step, and its tokens say both factors', async () => {
    const who = await personWithTwoFactor();
    const browser = new Visitor();
    const clientId = await registerPublicClient(browser);
    const proof = pkce();
    const start = await browser.get('/v1/oauth/authorize', {
      query: authorizeQuery(clientId, proof),
    });
    expect(start.location?.pathname).toBe('/login');

    // The password alone: the request is still sent to the login page.
    expect((await firstFactor(browser, who)).body).toEqual({ mfa_required: true });
    const early = await authorize(browser, clientId, proof);
    expect(early.code).toBeNull();
    expect(early.last.location?.pathname).toBe('/login');

    expect((await secondStep(browser, who.code())).status).toBe(200);
    const { code, last } = await authorize(browser, clientId, proof);
    if (!code) throw new Error(`authorize: ${last.status} ${JSON.stringify(last.body)}`);
    const tokens = await exchangeCode(browser, { clientId, code, verifier: proof.verifier });
    expect(tokens.status).toBe(200);
    const amr = claims(tokens.body.id_token as string).amr as string[];
    expect(amr).toEqual(expect.arrayContaining(['pwd', 'totp', 'mfa']));
  });

  it('holds the account after five wrong codes in a row, a right code included', async () => {
    const who = await personWithTwoFactor();
    const visitor = new Visitor();
    expect((await firstFactor(visitor, who)).body).toEqual({ mfa_required: true });

    const wrong = wrongCode(who.secret);
    for (let i = 0; i < 5; i += 1) {
      const reply = await secondStep(visitor, wrong);
      expect(reply.status).toBe(400);
      expect(reply.body.code).toBe('invalid_code');
    }
    const held = await secondStep(visitor, wrong);
    expect(held.status).toBe(429);
    expect(held.body.code).toBe('rate_limited');
    expect(held.body.retry_after).toBeGreaterThan(0);
    expect(held.body.retry_after).toBeLessThanOrEqual(60);

    const right = await secondStep(visitor, who.code());
    expect(right.status).toBe(429);
    expect(right.body.retry_after).toBeGreaterThan(0);
    expect(await signedIn(visitor)).toBe(false);

    // The count is the account's: starting the sign-in again elsewhere does not start it again.
    const elsewhere = new Visitor();
    expect((await firstFactor(elsewhere, who)).body).toEqual({ mfa_required: true });
    expect((await secondStep(elsewhere, who.code())).status).toBe(429);
    expect(await signedIn(elsewhere)).toBe(false);
  });

  it('lets one of two browsers through with the same backup code', async () => {
    const who = await personWithTwoFactor();
    const [a, b] = [new Visitor(), new Visitor()];
    expect((await firstFactor(a, who)).body).toEqual({ mfa_required: true });
    expect((await firstFactor(b, who)).body).toEqual({ mfa_required: true });

    const backup = who.backupCodes[1]!;
    const replies = await Promise.all([secondStep(a, backup), secondStep(b, backup)]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 400]);
    expect([await signedIn(a), await signedIn(b)].filter(Boolean)).toHaveLength(1);

    const row = await db().user.findUniqueOrThrow({ where: { email: who.email } });
    const metadata = row.metadata as { backupCodes: string[] };
    expect(metadata.backupCodes).toHaveLength(who.backupCodes.length - 1);
  });

  it('an account without two-factor signs in with the password as before', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const again = new Visitor();
    const first = await firstFactor(again, who);
    expect(typeof first.body.access_token).toBe('string');
    expect(first.body.mfa_required).toBeUndefined();
    expect(await signedIn(again)).toBe(true);
  });
});
