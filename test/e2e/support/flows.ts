import { createHash, randomBytes } from 'node:crypto';
import { db } from './db';
import { mailUrl, RESOURCE_SERVER } from './env';
import { Visitor, type Reply } from './http';
import type { SinkMessage } from './mail-sink';

export const REDIRECT_URI = 'https://app.e2e.test/callback';
/** The resource server the test clients ask tokens for (RFC 8707); registered in global setup. */
export const RESOURCE = RESOURCE_SERVER;
const TOKEN = '/v1/oauth/token';

export interface Person {
  email: string;
  password: string;
  userId: string;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

export interface TokenPair {
  access_token: string;
  refresh_token: string;
}

export const unique = (): string => randomBytes(8).toString('hex');

export function pkce(): Pkce {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** Password sign-up. The account's e-mail is not verified yet. */
export async function register(visitor: Visitor): Promise<Person> {
  // A domain of its own: mail to unproven addresses is limited per recipient
  // domain (MAIL_UNPROVEN_PER_DOMAIN_HOURLY_LIMIT), and the suite signs up
  // more people in a run than one domain may be mailed in an hour.
  const email = `person@${unique()}.e2e.test`;
  // Long and random: the sign-up checks passwords against breach lists.
  const password = `E2e-${randomBytes(18).toString('base64url')}`;
  const res = await visitor.post('/v1/auth/password/register', {
    json: { email, password, name: 'E2E Person' },
  });
  if (res.status !== 201) throw new Error(`register: ${res.status} ${JSON.stringify(res.body)}`);
  // The answer says nothing about the account (it is the same for an
  // address that was already registered), so the row is read.
  const row = await db().user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { email, password, userId: row.id };
}

const VERIFY_LINK = /\/verify-email\?token=([0-9a-f]+)/;

/** The newest mail to an address that matches, waited for: sending is asynchronous in places. */
export async function mailTo(email: string, matching: RegExp): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const res = await fetch(`${mailUrl()}/messages?to=${encodeURIComponent(email)}`);
    const found = ((await res.json()) as SinkMessage[]).filter((m) => matching.test(m.body));
    const last = found[found.length - 1];
    if (last) return last.body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no mail matching ${String(matching)} arrived for ${email}`);
}

const CODE_MAIL = /Your verification code: (\d{6})\b/;

/**
 * The newest one-time code mailed to an address, read from the subject of
 * the mail that carries it. Any six digits will not do: other mail to the
 * same person has them too (a colour in the HTML of the new-device notice,
 * which is sent in the background and can arrive after the code).
 */
export async function mailedCode(email: string): Promise<string> {
  const code = CODE_MAIL.exec(await mailTo(email, CODE_MAIL))?.[1];
  if (!code) throw new Error(`no code in the mail for ${email}`);
  return code;
}

/** Follow the verification link the sign-up mailed, as the login UI does. */
export async function verifyEmail(visitor: Visitor, email: string): Promise<Reply> {
  const token = VERIFY_LINK.exec(await mailTo(email, VERIFY_LINK))?.[1];
  return visitor.post('/v1/auth/identity/email/verify', { json: { token } });
}

/** Password sign-in: the visitor gets a session, the caller the first-party token. */
export async function login(visitor: Visitor, person: Person): Promise<string> {
  const res = await visitor.post('/v1/auth/password/login', {
    json: { email: person.email, password: person.password },
  });
  if (res.status >= 300) throw new Error(`login: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.access_token as string;
}

/** A person who signed up, verified the address and is signed in. */
export async function signedInPerson(visitor: Visitor): Promise<Person & { accessToken: string }> {
  const person = await register(visitor);
  const verified = await verifyEmail(visitor, person.email);
  if (verified.status >= 300) throw new Error(`verify: ${verified.status}`);
  return { ...person, accessToken: await login(visitor, person) };
}

/** RFC 7591 registration of a public client (PKCE, no secret). */
export async function registerPublicClient(visitor: Visitor): Promise<string> {
  const res = await visitor.post('/v1/oauth/register', {
    json: {
      client_name: `e2e ${unique()}`,
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
      scope: 'openid profile email offline_access',
    },
  });
  if (res.status !== 201)
    throw new Error(`register client: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.client_id as string;
}

export function authorizeQuery(clientId: string, proof: Pkce): Record<string, string | undefined> {
  return {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: 'openid profile email offline_access',
    state: unique(),
    code_challenge: proof.challenge,
    code_challenge_method: 'S256',
    resource: RESOURCE,
  };
}

/**
 * /authorize as a signed-in browser, then the consent screen as the login UI
 * drives it: the request is put to the server, which either answers with the
 * finished redirect or with a single-use ticket, and the approval is given on
 * that ticket. Returns the last answer when no code came back, so a refusal
 * can be asserted on.
 */
export async function authorize(
  visitor: Visitor,
  clientId: string,
  proof: Pkce,
): Promise<{ code: string | null; last: Reply }> {
  const first = await visitor.get('/v1/oauth/authorize', {
    query: authorizeQuery(clientId, proof),
  });
  const direct = first.location?.searchParams.get('code');
  if (direct && first.location?.href.startsWith(REDIRECT_URI)) return { code: direct, last: first };
  if (first.location?.pathname !== '/consent') return { code: null, last: first };

  const asked = await visitor.post('/v1/oauth/consent/request', {
    json: {
      clientId,
      redirectUri: REDIRECT_URI,
      scope: 'openid profile email offline_access',
      codeChallenge: proof.challenge,
      codeChallengeMethod: 'S256',
      resource: RESOURCE,
    },
  });
  if (asked.status !== 200) return { code: null, last: asked };
  if (asked.body.required !== true) return { code: codeIn(asked), last: asked };

  const approved = await visitor.post('/v1/oauth/consent/decision', {
    json: { ticket: asked.body.ticket as string, decision: 'approve' },
  });
  return { code: codeIn(approved), last: approved };
}

/** The code in the redirect the server built, and only when it goes to the registered address. */
function codeIn(reply: Reply): string | null {
  const to: unknown = reply.body?.redirect_to;
  if (typeof to !== 'string' || !to.startsWith(REDIRECT_URI)) return null;
  return new URL(to).searchParams.get('code');
}

export function exchangeCode(
  visitor: Visitor,
  input: { clientId: string; code: string; verifier?: string; redirectUri?: string },
): Promise<Reply> {
  return visitor.post(TOKEN, {
    form: {
      grant_type: 'authorization_code',
      client_id: input.clientId,
      code: input.code,
      redirect_uri: input.redirectUri ?? REDIRECT_URI,
      code_verifier: input.verifier,
    },
  });
}

export function refresh(visitor: Visitor, clientId: string, refreshToken: string): Promise<Reply> {
  return visitor.post(TOKEN, {
    form: { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken },
  });
}

/** The whole way to a token pair for a new person and a new public client. */
export async function tokensForNewPerson(): Promise<
  TokenPair & { clientId: string; person: Person; visitor: Visitor }
> {
  const visitor = new Visitor();
  const person = await signedInPerson(visitor);
  const clientId = await registerPublicClient(visitor);
  const proof = pkce();
  const { code, last } = await authorize(visitor, clientId, proof);
  if (!code) throw new Error(`authorize: ${last.status} ${JSON.stringify(last.body)}`);
  const res = await exchangeCode(visitor, { clientId, code, verifier: proof.verifier });
  if (res.status !== 200) throw new Error(`token: ${res.status} ${JSON.stringify(res.body)}`);
  return { ...(res.body as TokenPair), clientId, person, visitor };
}
