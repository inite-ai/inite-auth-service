import { randomBytes } from 'node:crypto';
import { closeDb, db } from './support/db';
import { authorize, exchangeCode, pkce, registerPublicClient, signedInPerson, unique } from './support/flows';
import { Visitor, answer } from './support/http';

afterAll(closeDb);

const password = (): string => `E2e-${randomBytes(18).toString('base64url')}`;

type Row = Record<string, unknown> & { details: Record<string, unknown> | null };

/** Rows matching `where`, waited for: the table is written after the answer. */
async function rows(where: Record<string, unknown>, atLeast = 1): Promise<Row[]> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const found = await db().securityEvent.findMany({ where, orderBy: { id: 'asc' } });
    // The id is a 64-bit number: as text, so a row can be printed.
    if (found.length >= atLeast) return found.map((r) => ({ ...r, id: r.id.toString() })) as unknown as Row[];
    await new Promise((r) => setTimeout(r, 100));
  }
  return [];
}

const byDomain = (event: string, domain: string): Record<string, unknown> => ({
  event,
  details: { path: ['emailDomain'], equals: domain },
});

/**
 * What the operator can read of an attempt on an account: which account,
 * which mailbox (as a keyed hash and a domain), by which door and why it was
 * refused, with the caller told nothing more than before.
 */
describe('attempts on an account are recorded with their target', () => {
  it('a wrong password names the account; an unknown address has a hash and no account', async () => {
    const person = await signedInPerson(new Visitor());
    const wrong = await new Visitor().post('/v1/auth/password/login', {
      json: { email: person.email, password: password() },
    });
    const domain = `${unique()}.e2e.test`;
    const local = `nobody-${unique()}`;
    const unknown = await new Visitor().post('/v1/auth/password/login', {
      json: { email: `${local}@${domain}`, password: password() },
    });
    expect([unknown.status, answer(unknown.body)]).toEqual([wrong.status, answer(wrong.body)]);

    const [known] = await rows({ event: 'signin.refused', subjectUserId: person.userId });
    expect(known).toMatchObject({
      outcome: 'refused',
      door: 'password',
      reason: 'bad_credentials',
      subjectUserId: person.userId,
      actorKind: 'anonymous',
    });
    expect(known!.details).toMatchObject({
      identifierHash: expect.stringMatching(/^[0-9a-f]{32}$/),
      emailDomain: person.email.split('@')[1],
      identifierKind: 'email',
    });

    const [stranger] = await rows(byDomain('signin.refused', domain));
    expect(stranger).toMatchObject({ door: 'password', reason: 'unknown_account', subjectUserId: null });
    expect(JSON.stringify([known, stranger])).not.toContain(local);
    expect(JSON.stringify(known)).not.toContain(person.email);
  });

  it('several spellings of one mailbox share one hash, and each request wrote one row', async () => {
    const domain = `${unique()}.e2e.test`;
    const local = `someone${unique()}`;
    for (const spelling of [`${local}@${domain}`, `${local.toUpperCase()}@${domain}`, `${local}+x@${domain}`]) {
      await new Visitor().post('/v1/auth/password/login', { json: { email: spelling, password: password() } });
    }
    const found = await rows(byDomain('signin.refused', domain), 3);
    expect(found).toHaveLength(3);
    expect(new Set(found.map((r) => r.details?.identifierHash)).size).toBe(1);
    expect(new Set(found.map((r) => r.ip)).size).toBe(3);
    // One row per request, whatever the event.
    const all = await db().securityEvent.findMany({ where: { requestId: { in: found.map((r) => r.requestId as string) } } });
    expect(all).toHaveLength(3);
  });

  it('a code and a link asked for an account, and a wrong code tried on it', async () => {
    const person = await signedInPerson(new Visitor());
    const visitor = new Visitor();
    expect((await visitor.post('/v1/auth/otp/request', { json: { email: person.email } })).status).toBe(200);
    const [code] = await rows({ event: 'signin.challenge_issued', door: 'email-code', subjectUserId: person.userId });
    expect(code).toMatchObject({ outcome: 'success' });
    expect(code!.details).toMatchObject({ emailDomain: person.email.split('@')[1] });

    const tried = await visitor.post('/v1/auth/otp/verify', { json: { email: person.email, code: '000000' } });
    expect(tried.status).toBe(401);
    const [miss] = await rows({ event: 'signin.refused', door: 'email-code', subjectUserId: person.userId });
    expect(miss).toMatchObject({ reason: 'code_invalid' });

    await new Visitor().post('/v1/auth/email/send-magic-link', { json: { email: person.email } });
    const [link] = await rows({ event: 'signin.challenge_issued', door: 'magic-link', subjectUserId: person.userId });
    expect(link).toBeDefined();
  });

  it('a password reset: asked for an account, asked for nobody, and confirmed with a token that is not one', async () => {
    const person = await signedInPerson(new Visitor());
    const domain = `${unique()}.e2e.test`;
    const asked = await new Visitor().post('/v1/auth/password/reset-request', { json: { email: person.email } });
    const nobody = await new Visitor().post('/v1/auth/password/reset-request', {
      json: { email: `nobody@${domain}` },
    });
    expect([nobody.status, nobody.body]).toEqual([asked.status, asked.body]);

    expect(await rows({ event: 'password_reset.requested', subjectUserId: person.userId })).toHaveLength(1);
    const [refused] = await rows(byDomain('password_reset.refused', domain));
    expect(refused).toMatchObject({ reason: 'unknown_account', subjectUserId: null, outcome: 'refused' });

    const visitor = new Visitor();
    const confirm = await visitor.post('/v1/auth/password/reset', {
      json: { token: randomBytes(32).toString('base64url'), password: password() },
    });
    expect(confirm.status).toBe(400);
    const [bad] = await rows({ event: 'signin.refused', door: 'password-reset', ip: visitor.ip });
    expect(bad).toMatchObject({ reason: 'token_invalid' });
  });

  it('ending every session and changing nothing else is recorded for the person', async () => {
    const visitor = new Visitor();
    const person = await signedInPerson(visitor);
    const res = await visitor.request('DELETE', '/v1/auth/session', { bearer: person.accessToken });
    expect(res.status).toBeLessThan(300);
    const [ended] = await rows({ event: 'session.revoked', subjectUserId: person.userId });
    expect(ended).toMatchObject({ actorKind: 'person', actorUserId: person.userId });
    expect(ended!.details).toMatchObject({ scope: 'all' });
  });

  it('a refused client authentication is a machine by its client id, with a reason of the closed set', async () => {
    const clientId = `nobody-${unique()}`;
    const res = await new Visitor().post('/v1/oauth/token', {
      form: { grant_type: 'client_credentials', client_id: clientId, client_secret: 'not-a-secret' },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const [refused] = await rows({ event: 'token.refused', clientId });
    expect(refused).toMatchObject({
      actorKind: 'machine',
      actorClientId: clientId,
      reason: 'invalid_client',
    });
    expect(refused!.details).toMatchObject({ grant: 'client_credentials' });
  });

  it('a refused grant names the client and the grant, and the account once the code is a real one', async () => {
    const visitor = new Visitor();
    const person = await signedInPerson(visitor);
    const clientId = await registerPublicClient(visitor);
    const guessed = await exchangeCode(new Visitor(), {
      clientId,
      code: randomBytes(32).toString('base64url'),
      verifier: pkce().verifier,
    });
    expect(guessed.status).toBe(400);
    const [unknown] = await rows({ event: 'token.refused', clientId, reason: 'invalid_grant' });
    expect(unknown).toMatchObject({ actorKind: 'machine', actorClientId: clientId, subjectUserId: null });
    expect(unknown!.details).toMatchObject({ grant: 'authorization_code' });

    const proof = pkce();
    const { code } = await authorize(visitor, clientId, proof);
    expect(code).toBeTruthy();
    const first = await exchangeCode(visitor, { clientId, code: code!, verifier: proof.verifier });
    expect(first.status).toBe(200);
    const again = await exchangeCode(visitor, { clientId, code: code!, verifier: proof.verifier });
    // The same answer as for a code nobody issued.
    expect([again.status, answer(again.body)]).toEqual([guessed.status, answer(guessed.body)]);
    const [replay] = await rows({ event: 'token.refused', clientId, reason: 'code_replay' });
    expect(replay).toMatchObject({
      outcome: 'refused',
      subjectUserId: person.userId,
      actorKind: 'person',
      actorUserId: person.userId,
      actorClientId: clientId,
    });
    expect(replay!.details).toMatchObject({
      grant: 'authorization_code',
      familyRevoked: true,
      accessTokensEnded: true,
    });
    // One row for the refused request, whatever the event.
    expect(await db().securityEvent.count({ where: { requestId: replay!.requestId as string } })).toBe(1);
  });

  it('no row of this run carries a reason outside the closed set or an address', async () => {
    const reasons = await db().securityEvent.groupBy({ by: ['reason'], where: { reason: { not: null } } });
    for (const { reason } of reasons) {
      expect(reason).toMatch(/^[a-z][a-z0-9_]{1,47}$/);
      expect(reason).not.toMatch(/^http_/);
    }
    const withAddress = await db().$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM security_events WHERE details::text ~ '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\\.[a-z]'`;
    expect(Number(withAddress[0]!.n)).toBe(0);
  });
});
