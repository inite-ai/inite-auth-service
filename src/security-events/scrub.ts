import { createHash } from 'node:crypto';

const EMAIL = /[A-Z0-9._%+-]+@([A-Z0-9-]+(?:\.[A-Z0-9-]+)+)/gi;
/** Three base64url parts starting with a JSON object: a signed token. */
const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g;
/** Keys whose value authenticates somebody. They are dropped, whatever they hold. */
const SECRET_KEY =
  /token|secret|password|passwd|cookie|authorization|assertion|signature|credential|private|session_?id|^(code|otp|pin|sid|jwt|proof)$/i;
const MAX_TEXT = 200;
const MAX_ITEMS = 50;
const MAX_DEPTH = 3;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** A stable reference to an address that says which mailbox provider, and not whose mailbox. */
export function emailRef(email: unknown): { emailHash: string; emailDomain: string } | null {
  if (typeof email !== 'string') return null;
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at < 1 || at === address.length - 1 || address.length > 320) return null;
  return { emailHash: sha256(address).slice(0, 16), emailDomain: scrubText(address.slice(at + 1)) };
}

/** The user agent is kept as a hash: enough to tell two devices apart, not to read. */
export function userAgentHash(userAgent: string | null | undefined): string | null {
  return userAgent ? sha256(userAgent).slice(0, 16) : null;
}

/**
 * Text as it may be stored: no control characters (a value cannot forge a
 * second log line), no address, no signed token, and a bounded length.
 */
export function scrubText(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(JWT, '[redacted]')
    .replace(
      EMAIL,
      (address: string, domain: string) =>
        `${sha256(address.toLowerCase()).slice(0, 16)}@${domain.toLowerCase()}`,
    )
    .slice(0, MAX_TEXT);
}

/** A column value: scrubbed text, or null for anything that is not text. */
export function scrubColumn(value: unknown): string | null {
  return typeof value === 'string' && value ? scrubText(value) : null;
}

function scrubValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ITEMS)
      .map((item) => scrubValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (typeof value === 'object') return scrubObject(value as Record<string, unknown>, depth + 1);
  return undefined;
}

function scrubObject(source: Record<string, unknown>, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source).slice(0, MAX_ITEMS)) {
    if (/^e-?mail$/i.test(key)) {
      Object.assign(out, emailRef(value) ?? {});
      continue;
    }
    // A count or a flag under such a name (`refreshTokensRevoked: 3`) is not a secret.
    if (SECRET_KEY.test(key) && typeof value !== 'number' && typeof value !== 'boolean') continue;
    const clean = scrubValue(value, depth);
    if (clean !== undefined) out[scrubText(key)] = clean;
  }
  return out;
}

/**
 * The details of an event as they are written. The catalogue's types keep
 * a caller from passing a secret; this is the second line, for a value that
 * came from a request or from an older audit call: keys that name a secret
 * are dropped, an address becomes a hash and its domain, a signed token is
 * redacted, and everything is bounded.
 */
export function scrubDetails(
  details: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!details) return null;
  const clean = scrubObject(details, 0);
  return Object.keys(clean).length > 0 ? clean : null;
}
