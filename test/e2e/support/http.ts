import { randomBytes, randomInt } from 'node:crypto';
import { baseUrl } from './env';

export interface Reply {
  status: number;
  /** Parsed JSON, or the text when the answer is not JSON. */
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The redirect target, parsed, when there is one. */
  location: URL | null;
  /** The media type of the answer, without its parameters. */
  contentType: string | null;
  /** The `X-Request-Id` the server answered with. */
  requestId: string | null;
}

export interface Call {
  query?: Record<string, string | undefined>;
  json?: unknown;
  form?: Record<string, string | undefined>;
  bearer?: string;
  /**
   * The challenge token sent with the request. Left out, a door that asks
   * for one gets a solved token for its action, as the sign-in pages send;
   * `null` sends none; a string is sent as it is.
   */
  challenge?: string | null;
  /** Request headers a browser would send by itself (`accept-language`). */
  headers?: Record<string, string>;
}

/** The doors that ask for a challenge token, and the action each is solved for (challenge.guard.ts). */
const CHALLENGE_ACTIONS: Record<string, string> = {
  '/v1/auth/password/register': 'signup',
  '/v1/auth/password/login': 'login',
  '/v1/auth/password/reset-request': 'password_reset',
  '/v1/auth/email/send-magic-link': 'magic_link',
  '/v1/auth/otp/request': 'email_code',
  // Asked only when the sign-in creates an account (signup-policy.service.ts).
  '/v1/auth/wallet/siwe/verify': 'wallet_signup',
  '/v1/auth/identity/email/attach': 'email_attach',
};

/** A token the suite's verifier accepts for this action, once (support/challenge-stub.ts). */
export const solvedChallenge = (action: string): string =>
  `e2e.${action}.${randomBytes(9).toString('base64url')}`;

/**
 * One visitor: its own cookie jar and its own network address.
 *
 * The address matters because every limit in the app is per address, account
 * or network, and the whole suite arrives from loopback. The app takes a
 * forwarded address only from a hop it trusts (src/common/client-ip.ts), and
 * loopback is one, as the reverse proxy is in production. Each visitor is
 * given an address in its own /24 of 198.18.0.0/15 (RFC 2544, never routed),
 * so one test cannot use up another's allowance and no limit is switched off.
 */
export class Visitor {
  readonly ip = `198.${18 + randomInt(2)}.${randomInt(256)}.${1 + randomInt(254)}`;
  private readonly cookies = new Map<string, string>();

  get(path: string, call: Call = {}): Promise<Reply> {
    return this.send('GET', path, call);
  }

  post(path: string, call: Call = {}): Promise<Reply> {
    return this.send('POST', path, call);
  }

  /** Any method, for the cases that walk the routes the controllers declare. */
  request(method: string, path: string, call: Call = {}): Promise<Reply> {
    return this.send(method, path, call);
  }

  hasSession(): boolean {
    return this.cookies.has('inite.sid');
  }

  /** The id of the browser session, read from the signed cookie (`s:<id>.<signature>`). */
  sessionId(): string | null {
    const cookie = this.cookies.get('__Host-inite.sid') ?? this.cookies.get('inite.sid');
    if (!cookie) return null;
    const value = decodeURIComponent(cookie);
    return value.startsWith('s:') ? value.slice(2, value.lastIndexOf('.')) : null;
  }

  private async send(method: string, path: string, call: Call): Promise<Reply> {
    const url = new URL(path, baseUrl());
    for (const [k, v] of Object.entries(call.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, v);
    }
    const headers: Record<string, string> = { ...call.headers, 'x-forwarded-for': this.ip };
    if (this.cookies.size > 0) {
      headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    if (call.bearer) headers.authorization = `Bearer ${call.bearer}`;
    const action = CHALLENGE_ACTIONS[url.pathname];
    const challenge =
      call.challenge === undefined && action ? solvedChallenge(action) : call.challenge;
    if (challenge) headers['x-turnstile-token'] = challenge;
    let body: string | undefined;
    if (call.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(call.json);
    } else if (call.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      const defined = Object.entries(call.form).filter(
        (e): e is [string, string] => e[1] !== undefined,
      );
      body = new URLSearchParams(defined).toString();
    }
    const res = await fetch(url, { method, headers, body, redirect: 'manual' });
    this.remember(res.headers.getSetCookie());
    const text = await res.text();
    const location = res.headers.get('location');
    return {
      status: res.status,
      body: parse(text),
      location: location ? new URL(location, baseUrl()) : null,
      contentType: res.headers.get('content-type')?.split(';')[0]?.trim() ?? null,
      requestId: res.headers.get('x-request-id'),
    };
  }

  private remember(setCookies: string[]): void {
    for (const line of setCookies) {
      const [pair = ''] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === '' || /expires=Thu, 01 Jan 1970/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

/**
 * A body without what names the one request (`instance` of a problem
 * document): for asserting that two requests were answered the same.
 */
export function answer(body: unknown): unknown {
  if (typeof body !== 'object' || body === null) return body;
  const { instance: _instance, ...rest } = body as Record<string, unknown>;
  return rest;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The claims of a JWT, unverified: for reading what was issued. */
export function claims(jwt: string): Record<string, unknown> {
  const part = jwt.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
}
