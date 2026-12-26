import { createHmac, randomBytes, randomInt } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { ethers } from 'ethers';
import { closeDb, db } from './support/db';
import { mailUrl, RESOURCE_SERVER, TELEGRAM_CLIENT_ID, telegramBotToken } from './support/env';
import {
  authorize,
  exchangeCode,
  mailTo,
  pkce,
  REDIRECT_URI,
  registerPublicClient,
  signedInPerson,
  unique,
} from './support/flows';
import { Visitor, type Reply } from './support/http';
import type { SinkMessage } from './support/mail-sink';

/**
 * An account created by a first wallet sign-in has no e-mail address. It is
 * a sign-in at this server only, until it adds an address and verifies it:
 * the whole of that, over HTTP against the real database, with the suite's
 * challenge on as it is for every other door.
 *
 * An account created by a Telegram Mini App has no address either, and is
 * not held: the initData its bot signed proved the Telegram user. It is
 * counted against the same hourly ceiling.
 */
const DENIED = {
  error: 'access_denied',
  error_description: 'An e-mail address must be added and verified first',
};
const ATTACH = '/v1/auth/identity/email/attach';
const LINK = /\/verify-email\?token=([0-9a-f]+)/;
const SWITCH = 'SIGNUP_REQUIRE_EMAIL_FOR_TOKENS';
/** The settings snapshot is re-read every 30 s (app-settings.store.ts). */
const SNAPSHOT_MS = 32_000;

interface WalletPerson {
  visitor: Visitor;
  wallet: ethers.HDNodeWallet;
  userId: string;
  accessToken: string;
}

/** How many accounts this file has created without an address, against the hour's ceiling of five. */
let created = 0;
let clientId: string;
/** The account of the first test, used again where any account with a wallet will do. */
let firstPerson: WalletPerson;

async function walletSignIn(
  visitor: Visitor,
  wallet: ethers.HDNodeWallet,
  challenge?: string | null,
): Promise<Reply> {
  const issued = await visitor.post('/v1/auth/wallet/siwe/challenge', {
    json: { address: wallet.address },
  });
  const message = issued.body.message as string;
  const signature = await wallet.signMessage(message);
  return visitor.post('/v1/auth/wallet/siwe/verify', { json: { message, signature }, challenge });
}

/** The secret of the client the suite's Telegram bot is bound to (support/env.ts). */
const telegramClientSecret = randomBytes(24).toString('hex');

/**
 * `Telegram.WebApp.initData` for one Telegram user, signed as Telegram signs
 * it (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)
 * with `botToken`. Each has its own query id, so each is a new payload.
 */
function initDataFor(telegramId: number, botToken: string = telegramBotToken()): string {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: `AAE${unique()}`,
    user: JSON.stringify({ id: telegramId, first_name: 'E2E', username: `e2e_${telegramId}` }),
  };
  const check = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

const newTelegramId = (): number => randomInt(1_000_000_000, 9_000_000_000);

/** What a product's Mini App sends: the initData and the /authorize it stands in for. No challenge token. */
function miniAppSignIn(visitor: Visitor, initData: string, challenge: string): Promise<Reply> {
  return visitor.post('/v1/auth/telegram/webapp', {
    json: {
      init_data: initData,
      client_id: TELEGRAM_CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'openid profile',
      resource: RESOURCE_SERVER,
    },
  });
}

/** The product's server redeems the code, as after any other sign-in. */
function redeemMiniAppCode(visitor: Visitor, code: string, verifier: string): Promise<Reply> {
  return visitor.post('/v1/oauth/token', {
    form: {
      grant_type: 'authorization_code',
      client_id: TELEGRAM_CLIENT_ID,
      client_secret: telegramClientSecret,
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    },
  });
}

const telegramAccount = (telegramId: number) =>
  db().oAuthIdentity.findFirst({
    where: { provider: 'telegram', providerSubject: String(telegramId) },
    select: { userId: true, user: { select: { email: true, createdAt: true } } },
  });

async function newWalletPerson(): Promise<WalletPerson> {
  const visitor = new Visitor();
  const wallet = ethers.Wallet.createRandom();
  const res = await walletSignIn(visitor, wallet);
  if (res.status !== 200)
    throw new Error(`wallet sign-in: ${res.status} ${JSON.stringify(res.body)}`);
  created += 1;
  return {
    visitor,
    wallet,
    userId: res.body.user.id as string,
    accessToken: res.body.access_token as string,
  };
}

const attach = (person: WalletPerson, email: string, challenge?: string | null): Promise<Reply> =>
  person.visitor.post(ATTACH, { json: { email }, bearer: person.accessToken, challenge });

const status = async (person: WalletPerson): Promise<unknown> =>
  (await person.visitor.get(ATTACH, { bearer: person.accessToken })).body;

const account = (userId: string) =>
  db().user.findUniqueOrThrow({
    where: { id: userId },
    select: { email: true, emailVerified: true, pendingEmail: true },
  });

async function mailsFor(email: string): Promise<SinkMessage[]> {
  const res = await fetch(`${mailUrl()}/messages?to=${encodeURIComponent(email)}`);
  return (await res.json()) as SinkMessage[];
}

async function tokensFor(person: WalletPerson): Promise<Reply> {
  const proof = pkce();
  const { code, last } = await authorize(person.visitor, clientId, proof);
  if (!code) return last;
  return exchangeCode(person.visitor, { clientId, code, verifier: proof.verifier });
}

beforeAll(async () => {
  clientId = await registerPublicClient(new Visitor());
  // The product whose Mini App signs people in: first-party, with a secret, bound to the suite's bot.
  await db().oAuthClient.create({
    data: {
      clientId: TELEGRAM_CLIENT_ID,
      clientSecretHash: await bcrypt.hash(telegramClientSecret, 4),
      name: 'E2E Mini App',
      redirectUris: [REDIRECT_URI],
      allowedScopes: ['openid', 'profile', 'email', 'offline_access'],
      allowedAudiences: [RESOURCE_SERVER],
      firstParty: true,
    },
  });
});
afterAll(async () => {
  await db().appSetting.deleteMany({ where: { key: SWITCH } });
  await db().oAuthClient.deleteMany({ where: { clientId: TELEGRAM_CLIENT_ID } });
  await closeDb();
});

describe('the line the rule applies from', () => {
  it('was written by the server when it started with the rule on', async () => {
    const row = await db().appSetting.findUnique({ where: { key: 'SIGNUP_REQUIRE_EMAIL_SINCE' } });
    expect(Number.isNaN(new Date(row?.value ?? '').getTime())).toBe(false);
    expect(new Date(row!.value).getTime()).toBeLessThanOrEqual(Date.now());
  });
});

describe('a wallet nobody has linked', () => {
  it('gets no account without a solved challenge, and a wallet that has one is not asked', async () => {
    const visitor = new Visitor();
    const wallet = ethers.Wallet.createRandom();
    for (const challenge of [null, `unsolved-${unique()}`]) {
      const refused = await walletSignIn(visitor, wallet, challenge);
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ error: 'challenge_failed' });
    }
    expect(await db().wallet.count({ where: { address: wallet.address.toLowerCase() } })).toBe(0);

    const first = await walletSignIn(visitor, wallet);
    created += 1;
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ is_new_user: true });
    firstPerson = {
      visitor,
      wallet,
      userId: first.body.user.id as string,
      accessToken: first.body.access_token as string,
    };

    // The same wallet again, from another browser, with no token at all.
    const again = await walletSignIn(new Visitor(), wallet, null);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ is_new_user: false, user: { id: first.body.user.id } });
  });

  it("a signature that is not the wallet's is answered the same whether the wallet has an account or not", async () => {
    for (const wallet of [firstPerson.wallet, ethers.Wallet.createRandom()]) {
      const visitor = new Visitor();
      const issued = await visitor.post('/v1/auth/wallet/siwe/challenge', {
        json: { address: wallet.address },
      });
      const message = issued.body.message as string;
      const signature = await ethers.Wallet.createRandom().signMessage(message);
      const res = await visitor.post('/v1/auth/wallet/siwe/verify', {
        json: { message, signature },
        challenge: null,
      });
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ message: 'Invalid signature' });
    }
  });
});

describe('an account created by wallet, until it adds an address', () => {
  let person: WalletPerson;
  beforeAll(async () => {
    person = await newWalletPerson();
  });

  it('is signed in here, and told the step applies', async () => {
    expect(person.visitor.sessionId()).toEqual(expect.any(String));
    expect(await status(person)).toEqual({ required: true, pending_email: null });
  });

  it('gets no authorization code', async () => {
    const res = await tokensFor(person);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject(DENIED);
    expect(await db().authorizationCode.count({ where: { userId: person.userId } })).toBe(0);
    const recorded = await db().securityEvent.findMany({
      where: { event: 'token.refused', reason: 'email_missing', subjectUserId: person.userId },
    });
    expect(recorded.length).toBeGreaterThan(0);
  });

  it('cannot add an address without the challenge, or one on the disposable-mail list', async () => {
    const email = `owner@${unique()}.e2e.test`;
    const unchallenged = await attach(person, email, null);
    expect(unchallenged.status).toBe(403);
    expect(unchallenged.body).toMatchObject({ error: 'challenge_failed' });

    const disposable = await attach(person, `owner-${unique()}@mailto.plus`);
    expect(disposable.status).toBe(400);
    expect(disposable.body).toMatchObject({
      message: 'Registration is not available for this email address',
    });
    expect(await account(person.userId)).toEqual({
      email: null,
      emailVerified: false,
      pendingEmail: null,
    });
  });

  it('is answered the same for an address another account has, and nothing is merged or mailed a link', async () => {
    const owner = await signedInPerson(new Visitor());
    const taken = await attach(person, owner.email);
    const free = await attach(person, `owner@${unique()}.e2e.test`);
    expect(taken.status).toBe(200);
    expect(taken.body).toEqual(free.body);
    await new Promise((r) => setTimeout(r, 400));
    expect((await mailsFor(owner.email)).filter((m) => /type=attach/.test(m.body))).toHaveLength(0);
    expect((await account(person.userId)).pendingEmail).not.toBe(owner.email);
    expect((await db().user.findUniqueOrThrow({ where: { email: owner.email } })).id).toBe(
      owner.userId,
    );
  });

  it('adds the address by the mailed link, only in the browser signed in to it, and then gets tokens', async () => {
    const email = `owner@${unique()}.e2e.test`;
    expect((await attach(person, email)).status).toBe(200);
    expect(await status(person)).toEqual({ required: true, pending_email: email });
    const mail = await mailTo(email, LINK);
    expect(mail).toMatch(/type=attach/);
    const token = LINK.exec(mail)?.[1];

    // Somebody else's browser, and one signed in to another account: nothing happens.
    const elsewhere = await new Visitor().post('/v1/auth/identity/email/verify', {
      json: { token },
    });
    expect(elsewhere.status).toBe(401);
    expect(await account(person.userId)).toMatchObject({ email: null, emailVerified: false });
    expect((await tokensFor(person)).body).toMatchObject(DENIED);

    const confirmed = await person.visitor.post('/v1/auth/identity/email/verify', {
      json: { token },
    });
    expect(confirmed.status).toBeLessThan(300);
    expect(await account(person.userId)).toEqual({
      email,
      emailVerified: true,
      pendingEmail: null,
    });
    // The session that confirmed is the one that goes on.
    expect(await status(person)).toEqual({ required: false, pending_email: null });

    const tokens = await tokensFor(person);
    expect(tokens.status).toBe(200);
    expect(tokens.body.access_token).toEqual(expect.any(String));
    expect(tokens.body.refresh_token).toEqual(expect.any(String));
  });
});

describe('a Telegram user nobody has linked, signing in through a Mini App', () => {
  const telegramId = newTelegramId();
  let userId: string;

  it('gets no account and no code for initData the bot did not sign', async () => {
    const forgedId = newTelegramId();
    const proof = pkce();
    const otherBot = `${randomInt(1_000_000, 9_999_999)}:${randomBytes(26).toString('base64url')}`;
    const signed = initDataFor(forgedId);
    const payloads = [
      // Signed with a token that is not the bound bot's.
      initDataFor(forgedId, otherBot),
      // The bot's signature, over a payload that named somebody else.
      signed.replace(String(forgedId), String(forgedId + 1)),
      // No signature at all.
      signed.replace(/&hash=[0-9a-f]+/, ''),
    ];
    for (const initData of payloads) {
      const res = await miniAppSignIn(new Visitor(), initData, proof.challenge);
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ error: 'access_denied' });
      expect(res.body.is_new_user).toBeUndefined();
    }
    expect(await telegramAccount(forgedId)).toBeNull();
    expect(await telegramAccount(forgedId + 1)).toBeNull();
  });

  it('gets an account with no address and a code, with no challenge to answer, and then tokens', async () => {
    const visitor = new Visitor();
    const proof = pkce();
    const res = await miniAppSignIn(visitor, initDataFor(telegramId), proof.challenge);
    expect(res.status).toBe(200);
    created += 1;
    expect(res.body).toMatchObject({ code: expect.any(String), is_new_user: true });

    const row = await telegramAccount(telegramId);
    expect(row?.user.email).toBeNull();
    // Created after the line: a wallet account this new is held.
    const line = await db().appSetting.findUnique({ where: { key: 'SIGNUP_REQUIRE_EMAIL_SINCE' } });
    expect(row!.user.createdAt.getTime()).toBeGreaterThanOrEqual(new Date(line!.value).getTime());
    userId = row!.userId;

    const tokens = await redeemMiniAppCode(visitor, res.body.code as string, proof.verifier);
    expect(tokens.status).toBe(200);
    expect(tokens.body.access_token).toEqual(expect.any(String));
    expect(
      await db().securityEvent.count({
        where: { event: 'token.refused', reason: 'email_missing', subjectUserId: userId },
      }),
    ).toBe(0);
    const recorded = await db().securityEvent.findFirst({
      where: { event: 'account.created', subjectUserId: userId },
    });
    expect(recorded).toMatchObject({ door: 'telegram', details: { contactProven: true } });
  });

  it('signs the same Telegram user in again to the same account, and a used payload is refused', async () => {
    const proof = pkce();
    const initData = initDataFor(telegramId);
    const again = await miniAppSignIn(new Visitor(), initData, proof.challenge);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ is_new_user: false });
    expect((await telegramAccount(telegramId))?.userId).toBe(userId);
    const tokens = await redeemMiniAppCode(new Visitor(), again.body.code as string, proof.verifier);
    expect(tokens.status).toBe(200);

    const replayed = await miniAppSignIn(new Visitor(), initData, pkce().challenge);
    expect(replayed.status).toBe(401);
    expect(replayed.body).toMatchObject({ error: 'access_denied', error_description: 'replayed' });
    expect(replayed.body.is_new_user).toBeUndefined();
  });
});

describe('an account created before the line', () => {
  it('is not held: it gets its code and tokens with no address, as before', async () => {
    const person = firstPerson;
    expect((await tokensFor(person)).body).toMatchObject(DENIED);
    await db().user.update({
      where: { id: person.userId },
      data: { createdAt: new Date('2025-01-01T00:00:00Z') },
    });
    expect(await status(person)).toEqual({ required: false, pending_email: null });
    const tokens = await tokensFor(person);
    expect(tokens.status).toBe(200);
    expect(tokens.body.refresh_token).toEqual(expect.any(String));
    expect((await account(person.userId)).email).toBeNull();
  });
});

describe('the hourly ceiling for accounts without an address, and the switch', () => {
  let held: WalletPerson;

  it('requests waiting at one domain make room for a newer one', async () => {
    const domain = `corp-${unique()}.test`;
    const earlier = await newWalletPerson();
    held = await newWalletPerson();
    expect((await attach(earlier, `a@${domain}`)).status).toBe(200);
    expect((await account(earlier.userId)).pendingEmail).toBe(`a@${domain}`);
    expect((await attach(held, `b@${domain}`)).status).toBe(200);
    // The earlier request's link no longer works; the account itself stays.
    expect((await account(earlier.userId)).pendingEmail).toBeNull();
    expect(await db().user.count({ where: { id: earlier.userId } })).toBe(1);
  });

  it('refuses the sixth such account of the hour with a 429, and still signs existing ones in', async () => {
    expect(created).toBeLessThanOrEqual(5);
    while (created < 5) await newWalletPerson();
    const wallet = ethers.Wallet.createRandom();
    const over = await walletSignIn(new Visitor(), wallet);
    expect(over.status).toBe(429);
    expect(over.body).toMatchObject({ error: 'signup_rate_limited' });
    expect(await db().wallet.count({ where: { address: wallet.address.toLowerCase() } })).toBe(0);
    expect((await walletSignIn(new Visitor(), held.wallet, null)).status).toBe(200);

    // The same ceiling for a new Telegram user: a valid payload creates nothing past it.
    const telegramId = newTelegramId();
    const refused = await miniAppSignIn(new Visitor(), initDataFor(telegramId), pkce().challenge);
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ error: 'signup_rate_limited' });
    expect(await telegramAccount(telegramId)).toBeNull();
  });

  it('with the rule switched off the account is issued tokens as before', async () => {
    expect((await tokensFor(held)).body).toMatchObject(DENIED);
    await db().appSetting.upsert({
      where: { key: SWITCH },
      create: { key: SWITCH, value: 'false' },
      update: { value: 'false' },
    });
    // No admin call here to refresh the snapshot: it is re-read on its own.
    await new Promise((r) => setTimeout(r, SNAPSHOT_MS));
    await status(held);
    await new Promise((r) => setTimeout(r, 500));
    expect(await status(held)).toMatchObject({ required: false });
    const tokens = await tokensFor(held);
    expect(tokens.status).toBe(200);
    expect((await account(held.userId)).email).toBeNull();
  }, 60_000);
});
