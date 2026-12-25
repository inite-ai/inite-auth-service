import { randomBytes } from 'node:crypto';
import { closeDb, db } from './support/db';
import { mailUrl } from './support/env';
import { login, signedInPerson, unique } from './support/flows';
import { Visitor, answer } from './support/http';
import type { SinkMessage } from './support/mail-sink';

afterAll(closeDb);

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 400));
const password = (): string => `E2e-${randomBytes(18).toString('base64url')}`;

async function mailsFor(email: string): Promise<SinkMessage[]> {
  const res = await fetch(`${mailUrl()}/messages?to=${encodeURIComponent(email)}`);
  return (await res.json()) as SinkMessage[];
}

/** The `signup.refused` rows for a domain, waited for: the table is written after the answer. */
async function refusals(domain: string, door: string): Promise<Array<Record<string, unknown>>> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const rows = await db().securityEvent.findMany({ where: { event: 'signup.refused', door } });
    const found = rows.filter((r) => (r.details as { emailDomain?: string })?.emailDomain === domain);
    if (found.length > 0) return found as unknown as Array<Record<string, unknown>>;
    await new Promise((r) => setTimeout(r, 100));
  }
  return [];
}

/**
 * The list of disposable-mail domains at each door that creates an account
 * or gives one a new address. The list is data the service fetched and keeps
 * in its database: the suite's setup stores one (`mailto.plus`, `fexpost.com`
 * and others) and the app loads it at start, as it does after a refresh.
 * `mailinator.com` is an entry of the short list kept in the code.
 */
describe('no account is created on a domain of the disposable-mail list', () => {
  it('password sign-up: refused with the one generic answer, nothing stored, nothing mailed', async () => {
    const local = unique();
    const email = `${local}@mailto.plus`;
    const res = await new Visitor().post('/v1/auth/password/register', {
      json: { email, password: password() },
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Registration is not available for this email address');

    // The same answer for an entry kept in the code and for a subdomain.
    for (const other of [`${local}@mailinator.com`, `${local}@mx.${unique()}.mailto.plus`]) {
      const again = await new Visitor().post('/v1/auth/password/register', {
        json: { email: other, password: password() },
      });
      expect([again.status, answer(again.body)]).toEqual([res.status, answer(res.body)]);
      expect(await db().user.count({ where: { email: other } })).toBe(0);
    }

    expect(await db().user.count({ where: { email } })).toBe(0);
    await settle();
    expect(await mailsFor(email)).toHaveLength(0);

    const rows = await refusals('mailto.plus', 'password');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toMatchObject({ outcome: 'refused', reason: 'email_domain_refused' });
    expect(JSON.stringify(rows.map((r) => [r.details, r.reason, r.targetId]))).not.toContain(local);
  });

  it('sign-in link: answers as for any address, sends and stores nothing', async () => {
    const email = `${unique()}@fexpost.com`;
    const ordinary = await new Visitor().post('/v1/auth/email/send-magic-link', {
      json: { email: `person@${unique()}.e2e.test` },
    });
    const res = await new Visitor().post('/v1/auth/email/send-magic-link', { json: { email } });
    expect([res.status, res.body]).toEqual([ordinary.status, ordinary.body]);
    await settle();
    expect(await mailsFor(email)).toHaveLength(0);
    expect(await db().magicLink.count({ where: { email } })).toBe(0);
    expect(await db().user.count({ where: { email } })).toBe(0);
    expect((await refusals('fexpost.com', 'magic-link')).length).toBeGreaterThan(0);
  });

  it('e-mail code: answers as for any address, sends nothing, and a code cannot create the account', async () => {
    const email = `${unique()}@fexbox.org`;
    const ordinary = await new Visitor().post('/v1/auth/otp/request', {
      json: { email: `person@${unique()}.e2e.test` },
    });
    const res = await new Visitor().post('/v1/auth/otp/request', { json: { email } });
    expect([res.status, res.body]).toEqual([ordinary.status, ordinary.body]);
    await settle();
    expect(await mailsFor(email)).toHaveLength(0);
    const verify = await new Visitor().post('/v1/auth/otp/verify', {
      json: { email, code: '000000' },
    });
    expect(verify.status).toBeGreaterThanOrEqual(400);
    expect(await db().user.count({ where: { email } })).toBe(0);
    expect((await refusals('fexbox.org', 'email-code')).length).toBeGreaterThan(0);
  });

  it('change of address: an account that exists does not take such an address', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const newEmail = `${unique()}@merepost.com`;
    const res = await visitor.post('/v1/auth/identity/email/change', {
      json: { newEmail, password: who.password },
      bearer: who.accessToken,
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Registration is not available for this email address');
    const row = await db().user.findUniqueOrThrow({ where: { id: who.userId } });
    expect(row.pendingEmail).toBeNull();
    await settle();
    expect(await mailsFor(newEmail)).toHaveLength(0);
    expect((await refusals('merepost.com', 'email-change')).length).toBeGreaterThan(0);
  });

  it('an account that already has such an address keeps signing in', async () => {
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const email = `${unique()}@mailto.plus`;
    await db().user.update({ where: { id: who.userId }, data: { email } });
    const token = await login(new Visitor(), { ...who, email });
    expect(typeof token).toBe('string');
  });

  it('a default exception is let through although the list names it', async () => {
    const email = `${unique()}@hastana.com`;
    const res = await new Visitor().post('/v1/auth/password/register', {
      json: { email, password: password() },
    });
    expect(res.status).toBe(201);
    expect(await db().user.count({ where: { email } })).toBe(1);
  });
});
