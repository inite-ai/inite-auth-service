import * as crypto from 'crypto';
import type { CacheItem, CacheProvider } from '@node-saml/node-saml';
import { RedisService } from '../../common/redis.service';

/** How long a person has to come back from the identity provider. */
export const SAML_REQUEST_TTL_SECONDS = 10 * 60;

/** An assertion with no NotOnOrAfter is remembered this long. */
const ASSERTION_TTL_FALLBACK_SECONDS = 24 * 60 * 60;

/** A request or assertion id is the other side's text: only its hash becomes a key. */
const digest = (id: string): string => crypto.createHash('sha256').update(id).digest('base64url');

const REQUEST_KEY = (connectionId: string, id: string) =>
  `saml:request:${connectionId}:${digest(id)}`;
const ASSERTION_KEY = (connectionId: string, id: string) =>
  `saml:assertion:${connectionId}:${digest(id)}`;

/**
 * The AuthnRequest ids one connection is waiting an answer for, kept in Redis
 * so the instance that receives the response finds what another instance
 * sent. node-saml's own store lives in the memory of one `SAML` object, and
 * a new one is built per request.
 *
 * One object serves one call: `saved` is the id node-saml generated for the
 * request this call built.
 */
export class SamlRequestStore implements CacheProvider {
  saved: string | null = null;

  constructor(
    private readonly redis: RedisService,
    private readonly connectionId: string,
  ) {}

  async saveAsync(key: string, value: string): Promise<CacheItem | null> {
    await this.redis.set(REQUEST_KEY(this.connectionId, key), value, SAML_REQUEST_TTL_SECONDS);
    this.saved = key;
    return { value, createdAt: Date.now() };
  }

  getAsync(key: string): Promise<string | null> {
    return this.redis.get(REQUEST_KEY(this.connectionId, key));
  }

  async removeAsync(key: string | null): Promise<string | null> {
    if (!key) return null;
    await this.redis.del(REQUEST_KEY(this.connectionId, key));
    return key;
  }
}

/**
 * Remember an assertion id until the assertion itself expires. `false` when
 * this connection has seen the id before: the assertion is a replay.
 */
export function claimAssertion(
  redis: RedisService,
  assertion: { connectionId: string; id: string; notOnOrAfterMs: number | null },
  nowMs: number = Date.now(),
): Promise<boolean> {
  const left =
    assertion.notOnOrAfterMs === null
      ? ASSERTION_TTL_FALLBACK_SECONDS
      : Math.ceil((assertion.notOnOrAfterMs - nowMs) / 1000);
  // Past its own expiry by the clock here, yet accepted within the allowed
  // skew: still remembered for as long as a request could be outstanding.
  const ttl = Math.max(left, SAML_REQUEST_TTL_SECONDS);
  return redis.setIfAbsent(ASSERTION_KEY(assertion.connectionId, assertion.id), '1', ttl);
}

type Timed = { $?: { NotOnOrAfter?: unknown } };
interface AssertionNode {
  $?: { ID?: unknown };
  Conditions?: Timed[];
  Subject?: Array<{ SubjectConfirmation?: Array<{ SubjectConfirmationData?: Timed[] }> }>;
}

const expiries = (nodes: Timed[] | undefined): number[] =>
  (nodes ?? []).map((n) => Date.parse(String(n.$?.NotOnOrAfter))).filter(Number.isFinite);

/**
 * The id and the latest expiry of an assertion, read from what node-saml
 * parsed out of the XML it verified the signature of (`profile.getAssertion()`).
 */
export function signedAssertion(
  parsed: unknown,
): { id: string; notOnOrAfterMs: number | null } | null {
  const assertion = (parsed as { Assertion?: AssertionNode } | undefined)?.Assertion;
  const id = assertion?.$?.ID;
  if (typeof id !== 'string' || !id) return null;
  const confirmed = (assertion?.Subject ?? [])
    .flatMap((s) => s.SubjectConfirmation ?? [])
    .flatMap((c) => c.SubjectConfirmationData ?? []);
  const times = [...expiries(assertion?.Conditions), ...expiries(confirmed)];
  return { id, notOnOrAfterMs: times.length ? Math.max(...times) : null };
}
