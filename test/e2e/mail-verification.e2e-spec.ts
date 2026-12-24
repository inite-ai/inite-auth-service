import { randomBytes } from 'node:crypto';
import { UnverifiedAccountsService } from '../../src/account/unverified-accounts.service';
import { fakeSettings } from '../../src/common/settings/settings.test-fixture';
import { closeDb, db } from './support/db';
import { mailUrl } from './support/env';
import { login, mailTo, register, unique, verifyEmail } from './support/flows';
import { Visitor } from './support/http';
import type { SinkMessage } from './support/mail-sink';

afterAll(closeDb);

const VERIFY = /\/verify-email\?token=([0-9a-f]+)/;
const NOT_ME = /\/not-me\?token=([\w-]+)/;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 400));
const newPassword = (): string => `E2e-${randomBytes(18).toString('base64url')}`;

async function mailsFor(email: string): Promise<SinkMessage[]> {
  const all = (await (await fetch(`${mailUrl()}/messages`)).json()) as SinkMessage[];
  return all.filter((m) => m.to.includes(email));
}

const signIn = (email: string, password: string) =>
  new Visitor().post('/v1/auth/password/login', { json: { email, password } });

describe('a password sign-up answers the same whatever the address', () => {
  it('for a new address, a waiting one and a verified one: same status, same body, no token', async () => {
    const first = new Visitor();
    const email = `person@${unique()}.e2e.test`;
    const password = newPassword();
    const body = { email, password, name: 'E2E Person' };

    const fresh = await first.post('/v1/auth/password/register', { json: body });
    const waiting = await new Visitor().post('/v1/auth/password/register', { json: { ...body, password: newPassword() } });
    expect((await verifyEmail(first, email)).status).toBeLessThan(300);
    await forgetWait(email);
    const taken = await new Visitor().post('/v1/auth/password/register', { json: { ...body, password: newPassword() } });

    for (const answer of [fresh, waiting, taken]) {
      expect(answer.status).toBe(201);
      expect(answer.body).toEqual(fresh.body);
    }
    expect(JSON.stringify(fresh.body)).not.toMatch(/access_token|"id"|did:/);
    expect(await db().user.count({ where: { email } })).toBe(1);
    // The first password is the account's; neither later one was stored.
    expect((await signIn(email, password)).status).toBeLessThan(300);

    // The verified owner is told by mail, where only they read it.
    expect(await mailTo(email, /You already have an account/)).toContain('nothing was created');
  });

  it('gives the browser no session as the account', async () => {
    const visitor = new Visitor();
    await register(visitor);
    const me = await visitor.get('/v1/auth/session/me');
    expect(me.body).toEqual({ authenticated: false });
  });
});

describe('who confirms the address decides what survives', () => {
  it('the browser that signed up keeps its password', async () => {
    const visitor = new Visitor();
    const person = await register(visitor);
    const verified = await verifyEmail(visitor, person.email);
    expect(verified.body).toMatchObject({ success: true, credentials_kept: true });
    expect(verified.body.set_password_token).toBeUndefined();
    expect(claimsOf(await login(visitor, person)).email_verified).toBe(true);
  });

  it('from any other browser the password set before goes, and the confirmer sets a new one', async () => {
    // Somebody registers an address with a password of their choosing…
    const registrant = new Visitor();
    const person = await register(registrant);
    const early = await login(registrant, person);
    expect(early).toEqual(expect.any(String));

    // …and the owner of the mailbox follows the link in their own browser.
    const owner = new Visitor();
    const verified = await verifyEmail(owner, person.email);
    expect(verified.body).toMatchObject({ success: true, credentials_kept: false });
    const setToken = verified.body.set_password_token as string;
    expect(setToken).toEqual(expect.any(String));

    const row = await db().user.findUniqueOrThrow({ where: { id: person.userId } });
    expect(row.emailVerified).toBe(true);
    expect(row.passwordHash).toBeNull();
    expect(row.name).toBeNull();
    expect((await signIn(person.email, person.password)).status).toBe(401);
    // The registrant's session ended with the proof.
    expect((await registrant.get('/v1/auth/session/me')).body.authenticated).toBe(false);

    const password = newPassword();
    const reset = await owner.post('/v1/auth/password/reset', { json: { token: setToken, password } });
    expect(reset.status).toBeLessThan(300);
    expect((await signIn(person.email, password)).status).toBeLessThan(300);
    expect((await signIn(person.email, person.password)).status).toBe(401);
  });

  it('signing in with that password in the same browser, before confirming, changes nothing', async () => {
    const visitor = new Visitor();
    const person = await register(visitor);
    await login(visitor, person);
    expect((await verifyEmail(visitor, person.email)).body).toMatchObject({ credentials_kept: true });
    // A sign-in elsewhere is not the sign-up: that browser did not choose the password.
    const other = await register(new Visitor());
    const elsewhere = new Visitor();
    await login(elsewhere, other);
    expect((await verifyEmail(elsewhere, other.email)).body).toMatchObject({ credentials_kept: false });
  });

  it('a sign-up form posted from another site does not make this browser the one that chose the password', async () => {
    const browser = new Visitor();
    const email = `person@${unique()}.e2e.test`;
    const password = newPassword();
    const posted = await browser.post('/v1/auth/password/register', { form: { email, password } });
    expect(posted.status).toBe(201);
    const verified = await verifyEmail(browser, email);
    expect(verified.body).toMatchObject({ credentials_kept: false });
    expect((await signIn(email, password)).status).toBe(401);
  });

  it('a verification link works once', async () => {
    const visitor = new Visitor();
    const person = await register(visitor);
    const token = VERIFY.exec(await mailTo(person.email, VERIFY))?.[1];
    const once = await visitor.post('/v1/auth/identity/email/verify', { json: { token } });
    const twice = await visitor.post('/v1/auth/identity/email/verify', { json: { token } });
    expect(once.status).toBeLessThan(300);
    expect(twice.status).toBe(400);
  });
});

describe('"this wasn\'t me"', () => {
  async function notMeToken(email: string): Promise<string> {
    return NOT_ME.exec(await mailTo(email, NOT_ME))?.[1] as string;
  }

  it('removes the waiting account and stops every door from mailing the address, until the owner allows it once', async () => {
    const registrant = new Visitor();
    const person = await register(registrant);
    const token = await notMeToken(person.email);

    const said = await new Visitor().post('/v1/auth/mail/not-me', { json: { token } });
    expect(said.status).toBe(200);
    expect(await db().user.count({ where: { email: person.email } })).toBe(0);
    expect(await db().mailSuppression.count({ where: { address: person.email, reason: 'not_me' } })).toBe(1);
    // Used once.
    expect((await new Visitor().post('/v1/auth/mail/not-me', { json: { token } })).status).toBe(400);

    // No door mails it now, and each answers as it always does.
    const before = (await mailsFor(person.email)).length;
    const link = await new Visitor().post('/v1/auth/email/send-magic-link', { json: { email: person.email } });
    const code = await new Visitor().post('/v1/auth/otp/request', { json: { email: person.email } });
    const owner = new Visitor();
    const password = newPassword();
    const again = await owner.post('/v1/auth/password/register', { json: { email: person.email, password } });
    expect([link.status, code.status, again.status]).toEqual([201, 200, 201]);
    await settle();
    expect((await mailsFor(person.email)).length).toBe(before);

    // A browser that did not start a sign-up for the address lifts nothing.
    await new Visitor().post('/v1/auth/mail/allow');
    expect(await db().mailSuppression.count({ where: { address: person.email, expiresAt: null } })).toBe(1);

    // The owner, from the browser of their own sign-up, lets mail through again.
    await forgetWait(person.email);
    expect((await owner.post('/v1/auth/mail/allow')).status).toBe(200);
    for (let i = 0; i < 30 && (await mailsFor(person.email)).length === before; i++) await settle();
    expect((await mailsFor(person.email)).length).toBe(before + 1);

    // Said again, it stays: the page lifts a mailbox once.
    const newer = (await mailsFor(person.email)).pop()?.body ?? '';
    const secondToken = NOT_ME.exec(newer)?.[1];
    expect((await new Visitor().post('/v1/auth/mail/not-me', { json: { token: secondToken } })).status).toBe(200);
    await forgetWait(person.email);
    await owner.post('/v1/auth/password/register', { json: { email: person.email, password } });
    expect((await owner.post('/v1/auth/mail/allow')).status).toBe(200);
    await settle();
    expect((await mailsFor(person.email)).length).toBe(before + 1);
    expect(await db().mailSuppression.count({ where: { address: person.email, expiresAt: null } })).toBe(1);
  });

  it('does not touch a verified account with that address, nor an account an operator disabled', async () => {
    const visitor = new Visitor();
    const kept = await register(visitor);
    const token = await notMeToken(kept.email);
    expect((await verifyEmail(visitor, kept.email)).status).toBeLessThan(300);
    expect((await new Visitor().post('/v1/auth/mail/not-me', { json: { token } })).status).toBe(200);
    expect(await db().user.count({ where: { email: kept.email, emailVerified: true } })).toBe(1);
    // Its mail is its own: a sign-in link still arrives.
    await new Visitor().post('/v1/auth/email/send-magic-link', { json: { email: kept.email } });
    await mailTo(kept.email, /\/verify\?token/);

    const disabled = await register(new Visitor());
    const disabledToken = await notMeToken(disabled.email);
    await db().user.update({ where: { id: disabled.userId }, data: { disabledAt: new Date() } });
    expect((await new Visitor().post('/v1/auth/mail/not-me', { json: { token: disabledToken } })).status).toBe(200);
    expect(await db().user.count({ where: { id: disabled.userId } })).toBe(1);
  });

  it('mail is sent as a one-off message: no list headers, a text part, and a link to a page', async () => {
    const person = await register(new Visitor());
    const raw = await mailTo(person.email, VERIFY);
    expect(raw).toMatch(/^Auto-Submitted: auto-generated/m);
    expect(raw).toMatch(/^X-Auto-Response-Suppress: All/m);
    expect(raw).not.toMatch(/^List-Unsubscribe/im);
    expect(raw).not.toMatch(/^Precedence:/im);
    expect(raw).toMatch(/Content-Type: text\/plain/);
    // The link opens a page of the login UI; nothing is done by opening it.
    expect(raw).toMatch(/https:\/\/login\.e2e\.test\/not-me\?token=/);
  });
});

describe('unverified accounts that nobody came back for', () => {
  const service = (env: Record<string, string>) =>
    new UnverifiedAccountsService(db() as never, fakeSettings(env));
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

  it('are counted when the switch is off and removed when it is on; disabled, verified, young and used ones stay', async () => {
    const tag = unique();
    const make = async (label: string, data: Record<string, unknown> = {}) =>
      db().user.create({
        data: { did: `did:e2e:${tag}:${label}`, email: `${label}@${tag}.e2e.test`, createdAt: hoursAgo(100), ...data },
      });
    const stale = await make('stale', { passwordHash: 'x' });
    const young = await make('young', { createdAt: hoursAgo(10) });
    const verified = await make('verified', { emailVerified: true });
    const disabled = await make('disabled', { disabledAt: new Date() });
    const banned = await make('banned', { passwordHash: '!banned-2026' });
    const locked = await make('locked', { lockoutUntil: new Date(Date.now() + 30 * 86_400_000) });
    const noEmail = await db().user.create({ data: { did: `did:e2e:${tag}:wallet`, createdAt: hoursAgo(100) } });
    const withKey = await make('with-passkey');
    await db().passkey.create({
      data: { userId: withKey.id, credentialId: `cred-${tag}`, publicKey: 'pk', counter: 0 },
    });
    const mine = { did: { startsWith: `did:e2e:${tag}:` } };

    const dry = await service({}).prune();
    expect(dry.dryRun).toBe(true);
    expect(dry.count).toBeGreaterThanOrEqual(1);
    expect(await db().user.count({ where: mine })).toBe(8);

    const real = await service({ UNVERIFIED_ACCOUNT_PRUNE_ENABLED: 'true' }).prune();
    expect(real.dryRun).toBe(false);
    const left = (await db().user.findMany({ where: mine, select: { id: true } })).map((u) => u.id).sort();
    expect(left).toEqual([young, verified, disabled, banned, locked, noEmail, withKey].map((u) => u.id).sort());
    expect(left).not.toContain(stale.id);

    // A shorter TTL reaches the young one; nothing else changes.
    await service({ UNVERIFIED_ACCOUNT_PRUNE_ENABLED: 'true', UNVERIFIED_ACCOUNT_TTL_HOURS: '5' }).prune();
    expect(await db().user.count({ where: { id: young.id } })).toBe(0);
    expect(await db().user.count({ where: mine })).toBe(6);
  });
});

function claimsOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
}

/**
 * The wait between two mails to one unproven mailbox is 60 s
 * (MAIL_PER_RECIPIENT_COOLDOWN_SECONDS); the test moves past it by removing
 * that one key, as a minute would.
 */
async function forgetWait(email: string): Promise<void> {
  const { default: Redis } = await import('ioredis');
  const { addressHash } = await import('../../src/common/mail-budget/mail-address');
  const { E2E_REDIS_HOST, E2E_REDIS_PASSWORD, E2E_REDIS_PORT } = await import('./support/env');
  const redis = new Redis({ host: E2E_REDIS_HOST, port: Number(E2E_REDIS_PORT), password: E2E_REDIS_PASSWORD || undefined });
  try {
    await redis.del(`mail:unproven:rcpt:cd:${addressHash(email)}`);
  } finally {
    redis.disconnect();
  }
}
