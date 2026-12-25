import { randomBytes } from 'node:crypto';
import Redis from 'ioredis';
import { closeDb, db } from './support/db';
import { E2E_REDIS_HOST, E2E_REDIS_PASSWORD, E2E_REDIS_PORT } from './support/env';
import { mailTo, unique } from './support/flows';
import { Visitor, type Reply } from './support/http';

afterAll(closeDb);

const VERIFY = /\/verify-email\?token=([0-9a-f]+)/;
const password = (): string => `E2e-${randomBytes(18).toString('base64url')}`;
/** A small domain of its own: not e2e.test, which the suite treats as a shared provider. */
const smallDomain = (): string => `q${unique()}.test`;

async function signUp(email: string): Promise<string> {
  const res = await new Visitor().post('/v1/auth/password/register', {
    json: { email, password: password() },
  });
  if (res.status !== 201) throw new Error(`register: ${res.status} ${JSON.stringify(res.body)}`);
  const token = VERIFY.exec(await mailTo(email, VERIFY))?.[1];
  if (!token) throw new Error('no verification link');
  return token;
}

const verify = (token: string): Promise<Reply> =>
  new Visitor().post('/v1/auth/identity/email/verify', { json: { token } });

const row = (email: string) => db().user.findUnique({ where: { email } });

async function refusals(reason: string, domain: string): Promise<unknown[]> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const rows = await db().securityEvent.findMany({ where: { event: 'signup.refused', reason } });
    const found = rows.filter((r) => (r.details as { emailDomain?: string })?.emailDomain === domain);
    if (found.length > 0) return found;
    await new Promise((r) => setTimeout(r, 100));
  }
  return [];
}

/**
 * An unverified sign-up never closes a domain: a newer one takes its place.
 * What is limited is the number of new accounts whose address was proven,
 * which only somebody reading a mailbox at the domain can use up.
 */
describe('unverified sign-ups waiting at one small domain', () => {
  it('an address parked on a domain does not keep its people out: the newer sign-up replaces it and verifies', async () => {
    const domain = smallDomain();
    const parkedToken = await signUp(`parked@${domain}`);
    expect(await row(`parked@${domain}`)).not.toBeNull();

    const realToken = await signUp(`real.person@${domain}`);
    // The older one made room, and its link is dead.
    expect(await row(`parked@${domain}`)).toBeNull();
    expect((await verify(parkedToken)).status).toBe(400);

    expect((await verify(realToken)).status).toBeLessThan(300);
    expect((await row(`real.person@${domain}`))?.emailVerified).toBe(true);
  });

  it('a verified account, a disabled one and another domain are left alone', async () => {
    const domain = smallDomain();
    const other = smallDomain();
    expect((await verify(await signUp(`verified@${domain}`))).status).toBeLessThan(300);
    await signUp(`disabled@${domain}`);
    await db().user.update({ where: { email: `disabled@${domain}` }, data: { disabledAt: new Date() } });
    await signUp(`elsewhere@${other}`);

    await signUp(`newcomer@${domain}`);
    expect(await row(`verified@${domain}`)).not.toBeNull();
    expect(await row(`disabled@${domain}`)).not.toBeNull();
    expect(await row(`elsewhere@${other}`)).not.toBeNull();
    expect(await row(`newcomer@${domain}`)).not.toBeNull();
  });

  it('a shared mailbox provider is not counted: both sign-ups wait', async () => {
    const [a, b] = [`e2e.${unique()}@gmail.com`, `e2e.${unique()}@gmail.com`];
    await signUp(a);
    await signUp(b);
    expect(await row(a)).not.toBeNull();
    expect(await row(b)).not.toBeNull();
  });
});

describe('new verified accounts at one small domain in a day', () => {
  it('the sixth proof is answered 429 with the account and its link kept, and passes once there is room', async () => {
    const domain = smallDomain();
    for (let i = 1; i <= 5; i++) {
      expect((await verify(await signUp(`p${i}@${domain}`))).status).toBeLessThan(300);
    }
    const sixth = await signUp(`p6@${domain}`);
    const refused = await verify(sixth);
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ error: 'try_later' });
    expect(JSON.stringify(refused.body)).not.toContain(domain);
    expect((await row(`p6@${domain}`))?.emailVerified).toBe(false);
    expect((await refusals('verified_domain_limit', domain)).length).toBeGreaterThan(0);

    // A day later the window has room. The suite does not wait a day: it
    // empties the window, which is all the passing of time does to it.
    const redis = new Redis({
      host: E2E_REDIS_HOST,
      port: Number(E2E_REDIS_PORT),
      password: E2E_REDIS_PASSWORD || undefined,
    });
    try {
      await redis.del(`signup:verified:dom:${domain}`);
    } finally {
      redis.disconnect();
    }
    expect((await verify(sixth)).status).toBeLessThan(300);
    expect((await row(`p6@${domain}`))?.emailVerified).toBe(true);
  });

  it('an e-mail code and a sign-in link over the limit are not used up either', async () => {
    const domain = smallDomain();
    for (let i = 1; i <= 5; i++) {
      expect((await verify(await signUp(`c${i}@${domain}`))).status).toBeLessThan(300);
    }
    const email = `c6@${domain}`;
    const asked = await new Visitor().post('/v1/auth/otp/request', { json: { email } });
    expect(asked.status).toBeLessThan(300);
    const code = /\b(\d{6})\b/.exec(await mailTo(email, /\b\d{6}\b/))?.[1];
    const first = await new Visitor().post('/v1/auth/otp/verify', { json: { email, code } });
    expect(first.status).toBe(429);
    expect(await row(email)).toBeNull();
    // The same code is still the code: it is refused for the limit again, not as wrong.
    const again = await new Visitor().post('/v1/auth/otp/verify', { json: { email, code } });
    expect(again.status).toBe(429);

    const linked = `c7@${domain}`;
    await new Visitor().post('/v1/auth/email/send-magic-link', { json: { email: linked } });
    const token = /\/verify\?token=([\w-]+)/.exec(await mailTo(linked, /\/verify\?token=/))?.[1];
    const clicked = await new Visitor().post('/v1/auth/email/verify', { json: { token } });
    expect(clicked.status).toBe(429);
    expect(await row(linked)).toBeNull();
    expect(await db().magicLink.count({ where: { email: linked, used: false } })).toBe(1);
  });
});
