import { randomBytes } from 'node:crypto';
import { closeDb, db } from './support/db';
import { mailUrl } from './support/env';
import { mailTo, register, unique, verifyEmail } from './support/flows';
import { Visitor } from './support/http';
import type { SinkMessage } from './support/mail-sink';

afterAll(closeDb);

/** Everything the sink holds for one address or, with `@domain`, for a domain. */
async function mailsFor(match: string): Promise<SinkMessage[]> {
  const all = (await (await fetch(`${mailUrl()}/messages`)).json()) as SinkMessage[];
  return all.filter((m) => m.to.some((to) => (match.startsWith('@') ? to.endsWith(match) : to === match)));
}

/** Sending is asynchronous in places: give a mail that should not exist time to show up. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 400));

const askLink = (email: string) =>
  new Visitor().post('/v1/auth/email/send-magic-link', { json: { email } });
const askCode = (email: string) => new Visitor().post('/v1/auth/otp/request', { json: { email } });

/**
 * Mail to addresses nobody has proven. Every request below comes from a
 * visitor with its own network address, as the requests of a proxy pool do:
 * what bounds the mail is counted per mail, not per caller.
 */
describe('a password sign-up mails the address once, with nothing the caller wrote', () => {
  it('sends the verification mail only, and the welcome after the address is proven', async () => {
    const visitor = new Visitor();
    const person = await register(visitor);
    await mailTo(person.email, /verify-email\?token=/);
    await settle();
    const before = await mailsFor(person.email);
    expect(before).toHaveLength(1);
    expect(before[0]?.body).not.toMatch(/Welcome/);
    expect(before[0]?.body).not.toContain('E2E Person');

    expect((await verifyEmail(visitor, person.email)).status).toBeLessThan(300);
    const welcome = await mailTo(person.email, /Welcome/);
    expect(welcome).toContain('Hello E2E Person!');
  });

  it('refuses a name that is markup or a link, and creates nothing', async () => {
    const email = `person@${unique()}.e2e.test`;
    const password = `E2e-${randomBytes(18).toString('base64url')}`;
    for (const name of ['<a href="https://example.test/x">open</a>', 'see https://example.test/x']) {
      const res = await new Visitor().post('/v1/auth/password/register', { json: { email, password, name } });
      expect(res.status).toBe(400);
    }
    expect(await db().user.count({ where: { email } })).toBe(0);
    await settle();
    expect(await mailsFor(email)).toHaveLength(0);
  });
});

describe('the budget for mail to unproven addresses', () => {
  it('stops at the per-domain limit, and the door answers the same before and after', async () => {
    const domain = `${unique()}.e2e.test`;
    const answers: string[] = [];
    // The default is 10 an hour per recipient domain; twelve strangers are named.
    for (let i = 0; i < 12; i++) {
      const res = i % 2 ? await askLink(`p${i}@${domain}`) : await askCode(`p${i}@${domain}`);
      answers.push(`${i % 2}:${res.status}:${JSON.stringify(res.body)}`);
    }
    expect(new Set(answers.filter((a) => a.startsWith('0:'))).size).toBe(1);
    expect(new Set(answers.filter((a) => a.startsWith('1:'))).size).toBe(1);
    await settle();
    expect(await mailsFor(`@${domain}`)).toHaveLength(10);
    // Nothing was stored for the two that got no mail.
    expect(await db().magicLink.count({ where: { email: { endsWith: `@${domain}` } } })).toBe(5);
  });

  it('one mailbox gets one mail inside the wait, whichever door asks and however it is spelled', async () => {
    const local = unique();
    const first = await askLink(`${local}@gmail.com`);
    const second = await askCode(`${local.slice(0, 4)}.${local.slice(4)}+tag@googlemail.com`);
    const third = await askLink(`${local.toUpperCase()}@gmail.com`);
    expect([first.status, second.status, third.status]).toEqual([201, 200, 201]);
    expect(third.body).toEqual(first.body);
    await settle();
    const all = (await (await fetch(`${mailUrl()}/messages`)).json()) as SinkMessage[];
    expect(all.filter((m) => m.to.some((to) => to.replace(/[.]|\+tag/g, '').startsWith(local))).length).toBe(1);
  });

  it('a second verification mail inside the wait is not sent and the first link still works', async () => {
    const visitor = new Visitor();
    const person = await register(visitor);
    const login = await visitor.post('/v1/auth/password/login', {
      json: { email: person.email, password: person.password },
    });
    const again = await visitor.post('/v1/auth/identity/email/resend-verification', {
      json: {},
      bearer: login.body.access_token as string,
    });
    expect(again.status).toBe(201);
    expect(again.body).toEqual({ success: true, message: 'Verification email sent' });
    await settle();
    expect(await mailsFor(person.email)).toHaveLength(1);
    expect((await verifyEmail(visitor, person.email)).status).toBeLessThan(300);
  });

  it('does not count mail to an address a verified account has', async () => {
    const visitor = new Visitor();
    const person = await register(visitor);
    expect((await verifyEmail(visitor, person.email)).status).toBeLessThan(300);
    // An unproven mailbox would get one inside the wait. (Three: the door's own per-address limit.)
    for (let i = 0; i < 3; i++) expect((await askLink(person.email)).status).toBe(201);
    await settle();
    const links = (await mailsFor(person.email)).filter((m) => /\/verify\?token/.test(m.body));
    expect(links.length).toBe(3);
  });
});
