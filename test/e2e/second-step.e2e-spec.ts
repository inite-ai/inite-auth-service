import * as speakeasy from 'speakeasy';
import { closeDb, db } from './support/db';
import { signedInPerson, type Person } from './support/flows';
import { claims, Visitor, type Reply } from './support/http';

afterAll(closeDb);

/** A person with two-factor on: the secret of their authenticator and their backup codes. */
async function personWithTwoFactor(): Promise<Person & { secret: string; backupCodes: string[] }> {
  const visitor = new Visitor();
  const who = await signedInPerson(visitor);
  const bearer = who.accessToken;
  const setup = await visitor.post('/v1/auth/identity/2fa/setup', { bearer, json: {} });
  const secret = setup.body.secret as string;
  const enabled = await visitor.post('/v1/auth/identity/2fa/enable', {
    bearer,
    json: { code: speakeasy.totp({ secret, encoding: 'base32' }) },
  });
  if (enabled.status >= 300) throw new Error(`enable: ${enabled.status}`);
  return { ...who, secret, backupCodes: enabled.body.backupCodes as string[] };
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
    const code = speakeasy.totp({ secret: who.secret, encoding: 'base32' });
    const elsewhere = new Visitor();
    expect((await elsewhere.get('/v1/auth/second-step')).body).toEqual({ pending: false });
    expect((await secondStep(elsewhere, code)).status).toBe(401);

    const wrong = await secondStep(visitor, code === '000000' ? '000001' : '000000');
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
