import { closeDb, db } from './support/db';
import { SoftwareAuthenticator, type Ceremony } from './support/authenticator';
import {
  authorize,
  exchangeCode,
  mailTo,
  pkce,
  registerPublicClient,
  signedInPerson,
  unique,
} from './support/flows';
import { claims, Visitor, type Reply } from './support/http';

afterAll(closeDb);

const REG_OPTIONS = '/v1/auth/passkey/registration/options';
const REG_VERIFY = '/v1/auth/passkey/registration/verify';
const AUTH_OPTIONS = '/v1/auth/passkey/authentication/options';
const AUTH_VERIFY = '/v1/auth/passkey/authentication/verify';

interface Owner {
  visitor: Visitor;
  bearer: string;
  userId: string;
  email: string;
  device: SoftwareAuthenticator;
  passkeyId: string;
}

/** The account page's "Add passkey": options, the authenticator, verify. */
async function addPasskey(
  visitor: Visitor,
  bearer: string,
  device: SoftwareAuthenticator,
  how: Ceremony = {},
): Promise<Reply> {
  const options = await visitor.post(REG_OPTIONS, { bearer, json: {} });
  if (options.status !== 201) return options;
  return visitor.post(REG_VERIFY, { bearer, json: { response: device.create(options.body, how) } });
}

/** A person with a verified address, signed in, who has added one passkey. */
async function personWithPasskey(device = new SoftwareAuthenticator()): Promise<Owner> {
  const visitor = new Visitor();
  const who = await signedInPerson(visitor);
  const added = await addPasskey(visitor, who.accessToken, device);
  if (added.status !== 201) throw new Error(`add passkey: ${added.status} ${JSON.stringify(added.body)}`);
  return {
    visitor,
    bearer: who.accessToken,
    userId: who.userId,
    email: who.email,
    device,
    passkeyId: added.body.passkeyId as string,
  };
}

/** The login page's passkey sign-in, in a browser of its own unless one is given. */
async function signIn(
  device: SoftwareAuthenticator,
  how: Ceremony = {},
  visitor = new Visitor(),
): Promise<Reply> {
  const options = await visitor.post(AUTH_OPTIONS, { json: {} });
  return visitor.post(AUTH_VERIFY, { json: { response: device.get(options.body, how) } });
}

/** Events are stored without the request waiting for them. */
async function events(where: Record<string, unknown>, atLeast = 1) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const rows = await db().securityEvent.findMany({ where });
    if (rows.length >= atLeast) return rows;
    await new Promise((r) => setTimeout(r, 50));
  }
  return db().securityEvent.findMany({ where });
}

describe('a passkey is added on the account page and signs in on the login page', () => {
  it('both ceremonies complete with a real authenticator, and the sign-in continues an OAuth request', async () => {
    const owner = await personWithPasskey();

    const listed = await owner.visitor.get('/v1/auth/passkey/list', { bearer: owner.bearer });
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0]).toMatchObject({ id: owner.passkeyId, synced: true, lastUsedAt: null });

    const browser = new Visitor();
    const signed = await signIn(owner.device, {}, browser);
    expect(signed.status).toBe(201);
    expect(signed.body.user).toMatchObject({ id: owner.userId, email: owner.email });
    const token = claims(signed.body.access_token as string);
    expect(token).toMatchObject({ userId: owner.userId, amr: ['fido', 'mfa'], email_verified: true });
    expect(typeof token.auth_time).toBe('number');

    // The session the sign-in made is the browser's: /authorize goes on to a code.
    const session = await browser.get('/v1/auth/session/me');
    expect(session.body).toMatchObject({ authenticated: true, user: { id: owner.userId } });
    const clientId = await registerPublicClient(browser);
    const proof = pkce();
    const { code } = await authorize(browser, clientId, proof);
    expect(code).toBeTruthy();
    const tokens = await exchangeCode(browser, { clientId, code: code!, verifier: proof.verifier });
    expect(tokens.status).toBe(200);
    expect(claims(tokens.body.id_token as string)).toMatchObject({ amr: ['fido', 'mfa'] });

    const after = await owner.visitor.get('/v1/auth/passkey/list', { bearer: owner.bearer });
    expect(after.body[0].lastUsedAt).toEqual(expect.any(String));
  });

  it('the login page way: an e-mailed code makes the account, then the passkey is added and signs in', async () => {
    const visitor = new Visitor();
    const email = `passkey@${unique()}.e2e.test`;
    expect((await visitor.post('/v1/auth/otp/request', { json: { email } })).status).toBe(200);
    const code = /\b(\d{6})\b/.exec(await mailTo(email, /\b\d{6}\b/))?.[1];
    const signedUp = await visitor.post('/v1/auth/otp/verify', { json: { email, code } });
    expect(signedUp.status).toBe(200);

    const device = new SoftwareAuthenticator();
    const added = await addPasskey(visitor, signedUp.body.access_token as string, device);
    expect(added.status).toBe(201);

    const signed = await signIn(device);
    expect(signed.status).toBe(201);
    expect(signed.body.user.email).toBe(email);
  });

  it('there is still no way to make an account with a passkey alone', async () => {
    const stranger = new Visitor();
    expect((await stranger.post(REG_OPTIONS, { json: {} })).status).toBe(401);
    expect((await stranger.post(REG_VERIFY, { json: { response: {} } })).status).toBe(401);
    expect((await stranger.post('/v1/auth/passkey/prepare-registration', { json: {} })).status).toBe(404);
  });
});

describe('what the browser is asked for', () => {
  it('registration: a discoverable credential with user verification, five minutes, no attestation, the ones already held excluded', async () => {
    const owner = await personWithPasskey();
    const options = await owner.visitor.post(REG_OPTIONS, { bearer: owner.bearer, json: {} });
    expect(options.body).toMatchObject({
      rp: { id: 'login.e2e.test' },
      timeout: 300_000,
      attestation: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    expect(options.body.authenticatorSelection.authenticatorAttachment).toBeUndefined();
    expect(Buffer.from(options.body.user.id as string, 'base64url').toString()).toBe(owner.userId);
    expect(options.body.excludeCredentials).toEqual([
      expect.objectContaining({ id: owner.device.credentialIds()[0] }),
    ]);
    // The same authenticator answers as a browser does: it already holds one.
    expect(() => owner.device.create(options.body)).toThrow(/previously registered/);
  });

  it('sign-in: no credential list, user verification, five minutes, whatever address is sent', async () => {
    const owner = await personWithPasskey();
    for (const json of [{}, { email: owner.email }, { email: `nobody-${unique()}@e2e.test` }]) {
      const options = await new Visitor().post(AUTH_OPTIONS, { json });
      expect(options.status).toBe(200);
      expect(Object.keys(options.body).sort()).toEqual(['challenge', 'rpId', 'timeout', 'userVerification']);
      expect(options.body).toMatchObject({
        rpId: 'login.e2e.test',
        timeout: 300_000,
        userVerification: 'required',
      });
    }
  });
});

describe('a challenge is used once, by the one it was issued to', () => {
  it('a sign-in assertion is refused the second time, and one over a challenge this server never issued', async () => {
    const owner = await personWithPasskey();
    const browser = new Visitor();
    const options = await browser.post(AUTH_OPTIONS, { json: {} });
    const assertion = owner.device.get(options.body);
    expect((await browser.post(AUTH_VERIFY, { json: { response: assertion } })).status).toBe(201);

    const replay = await new Visitor().post(AUTH_VERIFY, { json: { response: assertion } });
    expect([replay.status, replay.body.code]).toEqual([401, 'proof_failed']);
    expect(replay.body.detail).toMatch(/expired or was already used/);

    const invented = await signIn(owner.device, { challenge: Buffer.from(unique()).toString('base64url') });
    expect([invented.status, invented.body.code]).toEqual([401, 'proof_failed']);
  });

  it('a registration answer is accepted once, and only for the account that asked', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const bearer = who.accessToken;
    const options = await visitor.post(REG_OPTIONS, { bearer, json: {} });
    const answer = new SoftwareAuthenticator().create(options.body);

    // Somebody else, signed in, sends the answer made for this account's challenge.
    const other = new Visitor();
    const them = await signedInPerson(other);
    await other.post(REG_OPTIONS, { bearer: them.accessToken, json: {} });
    const theirs = await other.post(REG_VERIFY, { bearer: them.accessToken, json: { response: answer } });
    expect([theirs.status, theirs.body.code]).toEqual([400, 'proof_failed']);
    expect(await db().passkey.count({ where: { userId: them.userId } })).toBe(0);

    expect((await visitor.post(REG_VERIFY, { bearer, json: { response: answer } })).status).toBe(201);
    const again = await visitor.post(REG_VERIFY, { bearer, json: { response: answer } });
    expect([again.status, again.body.code]).toEqual([401, 'proof_failed']);
    expect(await db().passkey.count({ where: { userId: who.userId } })).toBe(1);
  });
});

describe('a ceremony the server does not accept is refused, never a server error', () => {
  it('sign-in: another origin, no user verification, a bad signature, a user handle of another account, an unknown passkey, a malformed answer', async () => {
    const owner = await personWithPasskey();
    const NOT_VERIFIED = /could not be verified/;
    const refusals: Array<[string, Ceremony | 'unknown' | 'signature' | 'malformed', RegExp]> = [
      ['another origin', { origin: 'https://login.e2e.test.example' }, NOT_VERIFIED],
      ['no user verification', { userVerified: false }, NOT_VERIFIED],
      [
        'a user handle of another account',
        { userHandle: Buffer.from('00000000-0000-4000-8000-000000000000').toString('base64url') },
        NOT_VERIFIED,
      ],
      ['a bad signature', 'signature', NOT_VERIFIED],
      ['an unknown passkey', 'unknown', /not registered for sign-in here/],
      ['a malformed answer', 'malformed', /Malformed/],
    ];
    for (const [what, how, says] of refusals) {
      const browser = new Visitor();
      const options = await browser.post(AUTH_OPTIONS, { json: {} });
      let response: Record<string, unknown>;
      if (how === 'malformed') {
        response = { id: 'x', response: {} };
      } else if (how === 'unknown') {
        const strangerDevice = new SoftwareAuthenticator();
        strangerDevice.create({
          challenge: 'unused',
          rp: { id: 'login.e2e.test', name: 'x' },
          user: { id: 'eA', name: 'x', displayName: 'x' },
        });
        response = strangerDevice.get(options.body);
      } else if (how === 'signature') {
        response = owner.device.get(options.body);
        (response.response as { signature: string }).signature = Buffer.from('not a signature').toString('base64url');
      } else {
        response = owner.device.get(options.body, how);
      }
      const res = await browser.post(AUTH_VERIFY, { json: { response } });
      expect([what, res.status, res.body.code]).toEqual([what, 400, 'proof_failed']);
      expect(res.contentType).toBe('application/problem+json');
      expect(res.body.detail).toMatch(says);
      expect(browser.sessionId()).toBeNull();
    }
    // Each is recorded as a refused passkey sign-in, with its reason.
    const unknown = await events({ event: 'signin.refused', door: 'passkey', reason: 'unknown_credential' });
    expect(unknown.length).toBeGreaterThan(0);
    const failed = await events({ event: 'signin.refused', door: 'passkey', reason: 'proof_failed' });
    expect(failed.length).toBeGreaterThanOrEqual(5);
    // The passkey still works afterwards.
    expect((await signIn(owner.device)).status).toBe(201);
  });

  it('registration: another origin, no user verification, a malformed answer, the same passkey twice', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const bearer = who.accessToken;

    const elsewhere = await addPasskey(visitor, bearer, new SoftwareAuthenticator(), {
      origin: 'https://login.e2e.test.example',
    });
    expect([elsewhere.status, elsewhere.body.code]).toEqual([400, 'proof_failed']);
    const touch = await addPasskey(visitor, bearer, new SoftwareAuthenticator(), { userVerified: false });
    expect([touch.status, touch.body.code]).toEqual([400, 'proof_failed']);
    await visitor.post(REG_OPTIONS, { bearer, json: {} });
    const malformed = await visitor.post(REG_VERIFY, { bearer, json: { response: { id: 'x', response: {} } } });
    expect([malformed.status, malformed.body.code]).toEqual([400, 'proof_failed']);
    expect(await db().passkey.count({ where: { userId: who.userId } })).toBe(0);

    const refused = await events({ event: 'passkey.refused', subjectUserId: who.userId }, 3);
    expect(refused).toHaveLength(3);
    expect(refused[0]).toMatchObject({ door: 'passkey', outcome: 'refused', reason: 'proof_failed' });

    // An authenticator that ignores the exclusion list and answers with the credential it already made.
    const device = new SoftwareAuthenticator();
    const first = await visitor.post(REG_OPTIONS, { bearer, json: {} });
    const answer = device.create(first.body) as { response: Record<string, string> };
    expect((await visitor.post(REG_VERIFY, { bearer, json: { response: answer } })).status).toBe(201);
    const second = await visitor.post(REG_OPTIONS, { bearer, json: {} });
    const clientData = JSON.parse(Buffer.from(answer.response.clientDataJSON!, 'base64url').toString());
    clientData.challenge = second.body.challenge;
    answer.response.clientDataJSON = Buffer.from(JSON.stringify(clientData)).toString('base64url');
    const twice = await visitor.post(REG_VERIFY, { bearer, json: { response: answer } });
    expect([twice.status, twice.body.code]).toEqual([409, 'conflict']);
    expect(twice.body.detail).toMatch(/already registered/);
  });
});

describe('a passkey sign-in is a sign-in like any other', () => {
  it('is recorded with its door and its account, and gives the browser a session id it did not arrive with', async () => {
    const owner = await personWithPasskey();
    const browser = new Visitor();
    expect((await signIn(owner.device, {}, browser)).status).toBe(201);
    const first = browser.sessionId();
    expect(first).toBeTruthy();
    expect((await signIn(owner.device, {}, browser)).status).toBe(201);
    expect(browser.sessionId()).toBeTruthy();
    expect(browser.sessionId()).not.toBe(first);

    const recorded = await events({ event: 'signin.succeeded', door: 'passkey', subjectUserId: owner.userId }, 2);
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({ outcome: 'success', actorKind: 'person', actorUserId: owner.userId });
    expect((recorded[0]!.details as { amr?: string[] }).amr).toEqual(['fido', 'mfa']);

    const added = await events({ event: 'passkey.added', subjectUserId: owner.userId });
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ door: 'passkey', targetType: 'passkey', targetId: owner.passkeyId });
  });

  it('the session it makes is recent enough to change credentials, as after a password sign-in', async () => {
    const owner = await personWithPasskey();
    const browser = new Visitor();
    const signed = await signIn(owner.device, {}, browser);
    const bearer = signed.body.access_token as string;
    const removed = await browser.post('/v1/auth/passkey/delete', { bearer, json: { passkeyId: owner.passkeyId } });
    expect(removed.status).toBeLessThan(300);
  });

  it('a disabled account is answered like a wrong credential, and a deleted one has no passkey', async () => {
    const owner = await personWithPasskey();
    await db().user.update({ where: { id: owner.userId }, data: { disabledAt: new Date() } });
    const disabled = await signIn(owner.device);
    expect(disabled.status).toBe(401);
    expect(disabled.body.detail).toBe('Invalid credentials');
    expect(disabled.body.access_token).toBeUndefined();

    await db().user.delete({ where: { id: owner.userId } });
    const gone = await signIn(owner.device);
    expect([gone.status, gone.body.code]).toEqual([400, 'proof_failed']);
    expect(gone.body.detail).toMatch(/not registered for sign-in here/);
  });

  it('an account whose address is not verified signs in as that: the token says so', async () => {
    const owner = await personWithPasskey();
    await db().user.update({ where: { id: owner.userId }, data: { emailVerified: false } });
    const signed = await signIn(owner.device);
    expect(signed.status).toBe(201);
    expect(claims(signed.body.access_token as string).email_verified).toBe(false);
  });
});

describe('the signature counter', () => {
  it('is kept for an authenticator that counts, and a value that goes back is refused', async () => {
    const owner = await personWithPasskey(new SoftwareAuthenticator(false));
    expect((await signIn(owner.device)).status).toBe(201);
    expect((await signIn(owner.device)).status).toBe(201);
    const row = () => db().passkey.findUniqueOrThrow({ where: { id: owner.passkeyId } });
    expect((await row()).counter).toBe(2);
    expect((await row()).deviceType).toBe('singleDevice');

    const copy = await signIn(owner.device, { counter: 1 });
    expect([copy.status, copy.body.code]).toEqual([400, 'proof_failed']);
    expect(copy.body.detail).toMatch(/counter went backwards/);
    expect((await row()).counter).toBe(2);
    const recorded = await events({ event: 'signin.refused', door: 'passkey', reason: 'counter_regressed' });
    expect(recorded.length).toBeGreaterThan(0);
  });

  it('a synced passkey, which never counts, keeps signing in', async () => {
    const owner = await personWithPasskey();
    for (let i = 0; i < 3; i++) expect((await signIn(owner.device)).status).toBe(201);
    expect((await db().passkey.findUniqueOrThrow({ where: { id: owner.passkeyId } })).counter).toBe(0);
  });
});

describe('a passkey stored with its id in base64, as old rows are', () => {
  it('still signs in, and its account can still add another', async () => {
    // An id with characters the two encodings write differently.
    let owner = await personWithPasskey();
    for (let i = 0; i < 20 && !/[-_]/.test(owner.device.credentialIds()[0]!); i++) {
      owner = await personWithPasskey();
    }
    const id = owner.device.credentialIds()[0]!;
    expect(id).toMatch(/[-_]/);
    const legacy = Buffer.from(id, 'base64url').toString('base64');
    expect(legacy).not.toBe(id);
    await db().passkey.update({ where: { id: owner.passkeyId }, data: { credentialId: legacy } });

    expect((await signIn(owner.device)).status).toBe(201);

    const options = await owner.visitor.post(REG_OPTIONS, { bearer: owner.bearer, json: {} });
    expect(options.status).toBe(201);
    expect(options.body.excludeCredentials).toEqual([expect.objectContaining({ id })]);
    const second = new SoftwareAuthenticator();
    const added = await owner.visitor.post(REG_VERIFY, {
      bearer: owner.bearer,
      json: { response: second.create(options.body) },
    });
    expect(added.status).toBe(201);
  });
});

describe('confirming with a passkey (step-up)', () => {
  it('raises the session of the same account and refuses a passkey of another', async () => {
    const owner = await personWithPasskey();
    const other = await personWithPasskey();
    const { visitor, bearer } = owner;

    const mine = await visitor.post('/v1/auth/passkey/step-up/options', { bearer, json: {} });
    expect(mine.status).toBe(200);
    const theirs = await visitor.post('/v1/auth/passkey/step-up/verify', {
      bearer,
      json: { response: other.device.get(mine.body) },
    });
    expect(theirs.status).toBe(403);

    const again = await visitor.post('/v1/auth/passkey/step-up/options', { bearer, json: {} });
    const raised = await visitor.post('/v1/auth/passkey/step-up/verify', {
      bearer,
      json: { response: owner.device.get(again.body) },
    });
    expect(raised.status).toBe(200);
    expect(raised.body.amr).toEqual(expect.arrayContaining(['pwd', 'fido', 'mfa']));
    const session = await visitor.get('/v1/auth/session/me');
    expect(session.body).toMatchObject({ authenticated: true, user: { id: owner.userId } });
  });
});

describe('removing a passkey', () => {
  it('removes it, records it, and the passkey no longer signs in', async () => {
    const owner = await personWithPasskey();
    const removed = await owner.visitor.post('/v1/auth/passkey/delete', {
      bearer: owner.bearer,
      json: { passkeyId: owner.passkeyId },
    });
    expect(removed.status).toBeLessThan(300);
    expect((await owner.visitor.get('/v1/auth/passkey/list', { bearer: owner.bearer })).body).toEqual([]);
    const gone = await signIn(owner.device);
    expect([gone.status, gone.body.code]).toEqual([400, 'proof_failed']);

    const recorded = await events({ event: 'passkey.removed', subjectUserId: owner.userId });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ door: 'passkey', targetId: owner.passkeyId });
  });

  it("is refused for another account's passkey", async () => {
    const owner = await personWithPasskey();
    const other = await personWithPasskey();
    const res = await owner.visitor.post('/v1/auth/passkey/delete', {
      bearer: owner.bearer,
      json: { passkeyId: other.passkeyId },
    });
    expect(res.status).toBe(400);
    expect(await db().passkey.count({ where: { id: other.passkeyId } })).toBe(1);
  });

  it('is refused when it is the only way into the account, and allowed once there is another', async () => {
    const owner = await personWithPasskey();
    // An account with nothing but the passkey: no address a code could go to, no password.
    await db().user.update({ where: { id: owner.userId }, data: { email: null, passwordHash: null } });
    const browser = new Visitor();
    const signed = await signIn(owner.device, {}, browser);
    const bearer = signed.body.access_token as string;

    const last = await browser.post('/v1/auth/passkey/delete', { bearer, json: { passkeyId: owner.passkeyId } });
    expect([last.status, last.body.code]).toEqual([409, 'conflict']);
    expect(last.body.detail).toMatch(/only way into the account/);
    expect(await db().passkey.count({ where: { userId: owner.userId } })).toBe(1);

    const second = new SoftwareAuthenticator();
    expect((await addPasskey(browser, bearer, second)).status).toBe(201);
    const first = await browser.post('/v1/auth/passkey/delete', { bearer, json: { passkeyId: owner.passkeyId } });
    expect(first.status).toBeLessThan(300);
    expect((await signIn(second)).status).toBe(201);
  });
});
