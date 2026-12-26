import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { closeDb, db } from './support/db';
import { ISSUER, mailUrl } from './support/env';
import { mailedCode, mailTo, pkce, REDIRECT_URI, signedInPerson, unique } from './support/flows';
import { claims, Visitor, type Reply } from './support/http';
import { ageSession } from './support/session-store';

afterAll(closeDb);

const SIXTEEN_MINUTES = 16 * 60;

/** Asked for a confirmation, in the words the account UI reads (RFC 9470). */
function expectAskedToConfirm(res: Reply): void {
  expect(res.status).toBe(401);
  expect(res.body.error).toBe('insufficient_user_authentication');
  expect(res.body.max_age).toBe(900);
}

describe('a change to credentials needs a recent sign-in', () => {
  it('is accepted right after the sign-in and asked to confirm a quarter of an hour later', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const bearer = who.accessToken;

    const fresh = await visitor.post('/v1/auth/identity/2fa/setup', { bearer, json: {} });
    expect(fresh.status).toBeLessThan(300);

    await ageSession(visitor, SIXTEEN_MINUTES);
    const password = `E2e-${randomBytes(18).toString('base64url')}`;
    const attempts: Array<[string, string, object]> = [
      ['POST', '/v1/auth/identity/change-password', { currentPassword: who.password, newPassword: password }],
      ['POST', '/v1/auth/identity/email/change', { newEmail: `other-${unique()}@e2e.test`, password: who.password }],
      ['POST', '/v1/auth/identity/2fa/setup', {}],
      ['POST', '/v1/auth/identity/2fa/disable', { code: '000000' }],
      ['POST', '/v1/auth/passkey/registration/options', {}],
      ['POST', '/v1/auth/passkey/delete', { passkeyId: 'none' }],
      ['POST', '/v1/auth/identity/wallet/ton/payload', {}],
      ['DELETE', '/v1/auth/identity/wallet/none', {}],
      ['DELETE', '/v1/auth/session', {}],
      ['DELETE', '/v1/auth/identity/account', { password: who.password }],
    ];
    for (const [method, path, json] of attempts) {
      expectAskedToConfirm(await visitor.request(method, path, { bearer, json }));
    }

    // Nothing was changed: the old password still signs in, the account is there.
    const again = await new Visitor().post('/v1/auth/password/login', {
      json: { email: who.email, password: who.password },
    });
    expect(again.status).toBeLessThan(300);
    // Reading the account needs no confirmation.
    expect((await visitor.get('/v1/auth/identity/me', { bearer })).status).toBe(200);
    expect((await visitor.get('/v1/auth/session/active', { bearer })).status).toBe(200);
  });

  it('is not accepted on the token alone, with no browser session behind it', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const res = await new Visitor().post('/v1/auth/identity/2fa/setup', {
      bearer: who.accessToken,
      json: {},
    });
    expectAskedToConfirm(res);
  });

  it('is accepted again after a code mailed to the account is confirmed', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const bearer = who.accessToken;
    await ageSession(visitor, SIXTEEN_MINUTES);
    expectAskedToConfirm(await visitor.post('/v1/auth/identity/2fa/setup', { bearer, json: {} }));

    const sent = await visitor.post('/v1/auth/otp/mfa/request', { bearer, json: { channel: 'email' } });
    expect(sent.status).toBe(200);
    const code = await mailedCode(who.email);
    const wrong = await visitor.post('/v1/auth/otp/mfa/verify', {
      bearer,
      json: { code: code === '000000' ? '000001' : '000000' },
    });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    expectAskedToConfirm(await visitor.post('/v1/auth/identity/2fa/setup', { bearer, json: {} }));

    const verified = await visitor.post('/v1/auth/otp/mfa/verify', { bearer, json: { code } });
    expect(verified.status).toBe(200);
    const after = await visitor.post('/v1/auth/identity/2fa/setup', { bearer, json: {} });
    expect(after.status).toBeLessThan(300);
  });

  it('mails that code only to an address the account has proven', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    await db().user.update({ where: { id: who.userId }, data: { emailVerified: false } });

    const inbox = async (): Promise<number> => {
      const res = await fetch(`${mailUrl()}/messages?to=${encodeURIComponent(who.email)}`);
      return ((await res.json()) as unknown[]).length;
    };
    const before = await inbox();

    const bearer = who.accessToken;
    // The request has no field for an address: one that is sent is refused.
    const elsewhere = await visitor.post('/v1/auth/otp/mfa/request', {
      bearer,
      json: { channel: 'email', email: `elsewhere-${unique()}@e2e.test` },
    });
    expect(elsewhere.status).toBe(400);
    const unproven = await visitor.post('/v1/auth/otp/mfa/request', { bearer, json: { channel: 'email' } });
    expect(unproven.status).toBe(400);
    expect(unproven.body.error).toBe('email_not_verified');
    expect(await inbox()).toBe(before);
  });

  it('is accepted again after a new sign-in', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    await ageSession(visitor, SIXTEEN_MINUTES);
    const signedIn = await visitor.post('/v1/auth/password/login', {
      json: { email: who.email, password: who.password },
    });
    const res = await visitor.post('/v1/auth/identity/2fa/setup', {
      bearer: signedIn.body.access_token as string,
      json: {},
    });
    expect(res.status).toBeLessThan(300);
  });
});

describe("a product's access token for this server", () => {
  const secret = randomBytes(24).toString('hex');
  let productToken: string;
  let visitor: Visitor;
  let own: string;

  beforeAll(async () => {
    // A first-party product that may ask for tokens with this server as their resource.
    const clientId = `inite-e2e${unique()}`;
    await db().oAuthClient.create({
      data: {
        clientId,
        clientSecretHash: await bcrypt.hash(secret, 4),
        name: 'E2E product',
        redirectUris: [REDIRECT_URI],
        allowedScopes: ['openid', 'profile', 'email'],
        allowedAudiences: [ISSUER],
        firstParty: true,
      },
    });
    visitor = new Visitor();
    own = (await signedInPerson(visitor)).accessToken;
    const proof = pkce();
    const authorized = await visitor.get('/v1/oauth/authorize', {
      query: {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        scope: 'openid profile email',
        state: unique(),
        code_challenge: proof.challenge,
        code_challenge_method: 'S256',
        resource: ISSUER,
      },
    });
    const code = authorized.location?.searchParams.get('code');
    if (!code) throw new Error(`authorize: ${authorized.status} ${authorized.location?.href}`);
    const res = await visitor.post('/v1/oauth/token', {
      form: {
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: secret,
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: proof.verifier,
      },
    });
    if (res.status !== 200) throw new Error(`token: ${res.status} ${JSON.stringify(res.body)}`);
    productToken = res.body.access_token as string;
    expect(claims(productToken).aud).toEqual(ISSUER);
  });

  it('reads the profile, the sessions and the passkeys', async () => {
    for (const path of ['/v1/auth/identity/me', '/v1/auth/session/active', '/v1/auth/passkey/list']) {
      const res = await new Visitor().get(path, { bearer: productToken });
      expect({ path, status: res.status }).toEqual({ path, status: 200 });
    }
  });

  it('changes nothing: the profile and the sessions take this server’s own token', async () => {
    const outside = new Visitor();
    const sessions = await visitor.get('/v1/auth/session/active', { bearer: own });
    const id = (sessions.body as Array<{ id: string }>)[0]?.id ?? 'none';
    const attempts: Array<[string, string]> = [
      ['PUT', '/v1/auth/identity/profile'],
      ['DELETE', `/v1/auth/session/${id}`],
      ['DELETE', '/v1/auth/session'],
    ];
    for (const [method, path] of attempts) {
      const res = await outside.request(method, path, {
        bearer: productToken,
        json: { name: 'Changed by a product' },
      });
      expect({ path, status: res.status }).toEqual({ path, status: 401 });
    }
    const me = await visitor.get('/v1/auth/identity/me', { bearer: own });
    expect(me.body.name).toBe('E2E Person');
    // The same change with this server's own token is made.
    const changed = await visitor.request('PUT', '/v1/auth/identity/profile', {
      bearer: own,
      json: { name: 'E2E Person II' },
    });
    expect(changed.status).toBe(200);
  });
});

describe('a mailed e-mail verification code', () => {
  it('completes an e-mail change only in a browser signed in to the account that asked', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const newEmail = `moved-${unique()}@e2e.test`;
    const asked = await visitor.post('/v1/auth/identity/email/change', {
      bearer: who.accessToken,
      json: { newEmail, password: who.password },
    });
    expect(asked.status).toBeLessThan(300);
    const token = /verify-email\?token=([0-9a-f]+)/.exec(await mailTo(newEmail, /verify-email\?token=/))?.[1];
    expect(token).toBeDefined();

    const other = new Visitor();
    await signedInPerson(other);
    for (const elsewhere of [new Visitor(), other]) {
      const refused = await elsewhere.post('/v1/auth/identity/email/verify', { json: { token } });
      expect(refused.status).toBe(401);
      expect(refused.body.code).toBe('unauthenticated');
    }
    const pending = await db().user.findUniqueOrThrow({ where: { id: who.userId } });
    expect(pending).toMatchObject({ email: who.email, pendingEmail: newEmail });
    expect(pending.pendingEmailTokenHash).toEqual(expect.any(String));

    const confirmed = await visitor.post('/v1/auth/identity/email/verify', { json: { token } });
    expect(confirmed.status).toBeLessThan(300);
    const row = await db().user.findUniqueOrThrow({ where: { id: who.userId } });
    expect(row).toMatchObject({ email: newEmail, emailVerified: true, pendingEmail: null });
  });

  it('is burned by five wrong ones against a pending e-mail change, and each step is a security event', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const bearer = who.accessToken;
    const newEmail = `moved-${unique()}@e2e.test`;
    const asked = await visitor.post('/v1/auth/identity/email/change', {
      bearer,
      json: { newEmail, password: who.password },
    });
    expect(asked.status).toBeLessThan(300);
    const token = /verify-email\?token=([0-9a-f]+)/.exec(await mailTo(newEmail, /verify-email\?token=/))?.[1];
    expect(token).toBeDefined();

    // Together, from the signed-in browser: counted one by one against the account.
    const wrong = await Promise.all(
      Array.from({ length: 5 }, (_v, i) =>
        visitor.post('/v1/auth/identity/email/verify', { json: { token: `${'0'.repeat(63)}${i}` } }),
      ),
    );
    expect(wrong.map((r) => r.status)).toEqual([400, 400, 400, 400, 400]);
    const right = await visitor.post('/v1/auth/identity/email/verify', { json: { token } });
    expect(right.status).toBe(400);
    const row = await db().user.findUniqueOrThrow({ where: { id: who.userId } });
    expect(row).toMatchObject({ email: who.email, pendingEmail: null, pendingEmailTokenHash: null });

    const events = async () =>
      db().securityEvent.findMany({ where: { subjectUserId: who.userId, event: { startsWith: 'email.' } } });
    let rows = await events();
    for (let i = 0; i < 50 && rows.length < 9; i++) {
      await new Promise((r) => setTimeout(r, 100));
      rows = await events();
    }
    const count = (name: string) => rows.filter((r) => r.event === name).length;
    expect(count('email.change_requested')).toBe(1);
    // Five wrong codes, then the right one against nothing pending.
    expect(rows.filter((r) => r.reason === 'wrong_code')).toHaveLength(5);
    expect(rows.filter((r) => r.reason === 'nothing_pending')).toHaveLength(1);
    expect(count('email.code_burned')).toBe(1);
    // The sign-up's own verification, and no change.
    expect(rows.filter((r) => r.event === 'email.verified').map((r) => r.details)).toEqual([{ kind: 'signup' }]);
    expect(JSON.stringify(rows.map((r) => [r.reason, r.details, r.targetId]))).not.toContain(newEmail);
  });
});

describe('asking to change to an address', () => {
  it('answers the same for an address another account has as for a free one, and mails it no link', async () => {
    const owner = await signedInPerson(new Visitor());
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const ask = (newEmail: string) =>
      visitor.post('/v1/auth/identity/email/change', {
        bearer: who.accessToken,
        json: { newEmail, password: who.password },
      });

    const free = await ask(`free-${unique()}@e2e.test`);
    const taken = await ask(owner.email);
    expect(free.status).toBeLessThan(300);
    expect([taken.status, taken.body]).toEqual([free.status, free.body]);

    // The account reads its request as pending; no link exists for it.
    const me = await visitor.get('/v1/auth/identity/me', { bearer: who.accessToken });
    expect(me.body.pendingEmailChange).toMatchObject({ newEmail: owner.email });
    const row = await db().user.findUniqueOrThrow({ where: { id: who.userId } });
    expect(row).toMatchObject({ email: who.email, pendingEmail: owner.email, pendingEmailTokenHash: null });
    expect((await db().user.findUniqueOrThrow({ where: { email: owner.email } })).id).toBe(owner.userId);

    const refusals = async () =>
      db().securityEvent.findMany({
        where: { subjectUserId: who.userId, event: 'credential.change_refused' },
      });
    let refused = await refusals();
    for (let i = 0; i < 50 && refused.length < 1; i++) {
      await new Promise((r) => setTimeout(r, 100));
      refused = await refusals();
    }
    expect(refused.map((r) => r.reason)).toEqual(['address_taken']);
  });
});
