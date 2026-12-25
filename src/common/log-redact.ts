import { emailIdentifierHash, identifierHash as keyedHash } from './identifier-hash';
import { networkOf } from './ip-subnet';

/** The levels of a log record, as they are written. */
export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'verbose';

export const REDACTED = '[redacted]';

const MAX_DEPTH = 5;
const MAX_ITEMS = 50;
const MAX_TEXT = 8000;

// Bounded quantifiers: the patterns run over text a caller controls.
const EMAIL = /[A-Z0-9._%+-]{1,64}@[A-Z0-9-]{1,63}(?:\.[A-Z0-9-]{1,63}){1,8}/gi;
/** Three base64url parts starting with a JSON object: a signed token. */
const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g;
/** An `Authorization` value quoted in a message. */
const BEARER = /\b(Bearer|DPoP)\s+[\w.~+/=-]{16,}/gi;
/** A credential carried in a query string. */
const QUERY_SECRET =
  /([?&](?:access_token|refresh_token|id_token|token|code|client_secret|password|state)=)[^&\s#]{1,4096}/gi;
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]+/g;

/** Keys whose value authenticates somebody: the value is never written. */
const SECRET_KEY =
  /token|secret|password|passwd|cookie|authorization|assertion|signature|credential|private_?key|^(code|otp|pin|jwt|proof)$|_code$|(device|user|auth|verification|recovery|backup)Code$/i;
const EMAIL_KEY = /e-?mail$/i;
const PHONE_KEY = /phone(_?number)?$/i;
const SESSION_KEY = /^sid$|session_?id$/i;
const IP_KEY = /^ip$|^ip_?address$|_ip$|[a-z]Ip$|[a-z]IpAddress$/;
const URL_KEY = /^path$|ur[il]$/i;

/**
 * A stable reference to an identifier (a session id, a phone number): the
 * first 16 hex characters of its keyed hash (HMAC-SHA256 under a key derived
 * from a secret of this deployment, identifier-hash.ts). Without the key a
 * list of known values cannot be hashed and compared, and every replica
 * writes the same value before and after a restart.
 */
export function identifierHash(value: string): string {
  return keyedHash(value).slice(0, 16);
}

/**
 * The reference to an e-mail address: the first 16 hex characters of the
 * `identifierHash` a security event carries for the same mailbox
 * (security-events/identifier-hash.ts), so a log line and an event that name
 * one mailbox can be matched.
 */
export function emailHash(address: string): string {
  return emailIdentifierHash(address).slice(0, 16);
}

/**
 * Text as it may be written: an e-mail address becomes its hash, a bearer
 * value, a signed token and a credential in a query string are redacted, and
 * the length is bounded. Line breaks are kept (a stack trace is text too);
 * `singleLine` collapses them for a message.
 */
export function redactText(text: string, singleLine = false): string {
  const bounded = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
  const clean = bounded
    .replace(JWT, REDACTED)
    .replace(BEARER, `$1 ${REDACTED}`)
    .replace(QUERY_SECRET, `$1${REDACTED}`)
    .replace(EMAIL, (address: string) => `email:${emailHash(address)}`);
  return singleLine ? clean.replace(CONTROL, ' ') : clean.replace(/[\u2028\u2029]/g, ' ');
}

const keepsIp = (level: LogLevel): boolean =>
  level === 'warn' || level === 'error' || level === 'fatal';

/** A count or a flag under a sensitive name (`hasCookie: true`) says nothing about the value. */
const isPlain = (value: unknown): value is number | boolean | null | undefined =>
  value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean';

function redactValue(value: unknown, level: LogLevel, depth: number): unknown {
  if (typeof value === 'string') return redactText(value);
  if (isPlain(value)) return value ?? undefined;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof Error) return { name: value.name, message: redactText(value.message) };
  if (typeof value !== 'object' || Buffer.isBuffer(value)) return undefined;
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ITEMS)
      .map((item) => redactValue(item, level, depth + 1))
      .filter((item) => item !== undefined);
  }
  return redactObject(value as Record<string, unknown>, level, depth + 1);
}

/** A sensitive key whose value is text: the entry that is written in its place. */
function redactTextByKey(key: string, text: string, level: LogLevel): [string, unknown] | null {
  if (EMAIL_KEY.test(key)) return [`${key}Hash`, emailHash(text)];
  if (PHONE_KEY.test(key) || SESSION_KEY.test(key)) return [`${key}Hash`, identifierHash(text)];
  if (IP_KEY.test(key)) return [key, keepsIp(level) ? text : networkOf(text)];
  // A query string can carry a credential; the path says where.
  if (URL_KEY.test(key)) return [key, redactText(text.split('?')[0] ?? '')];
  return null;
}

const IDENTIFIER_KEY = (key: string): boolean =>
  EMAIL_KEY.test(key) || PHONE_KEY.test(key) || SESSION_KEY.test(key);

/** What a sensitive key becomes: a replacement entry, or null when the key is ordinary. */
function redactByKey(key: string, value: unknown, level: LogLevel): [string, unknown] | null {
  if (SECRET_KEY.test(key)) return [key, REDACTED];
  if (typeof value === 'string') return redactTextByKey(key, value, level);
  // An object under an identifier's name is not written at all.
  return IDENTIFIER_KEY(key) ? [key, REDACTED] : null;
}

function redactObject(
  source: Record<string, unknown>,
  level: LogLevel,
  depth: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source).slice(0, MAX_ITEMS)) {
    const replaced = isPlain(value) ? null : redactByKey(key, value, level);
    const [name, clean] = replaced ?? [key, redactValue(value, level, depth)];
    if (clean !== undefined) out[redactText(name, true)] = clean;
  }
  return out;
}

/**
 * The structured fields of a log record as they are written. Decided by key
 * name, at any depth: a credential is replaced by a marker, an e-mail address,
 * a phone number and a session id by a hash, an IP address by its network
 * (/24, /64) below `warn`, a URL by its path. Every string value also passes
 * `redactText`. Depth and width are bounded, so any object can be passed.
 */
export function redactFields(
  fields: Record<string, unknown> | undefined,
  level: LogLevel,
): Record<string, unknown> {
  return fields ? redactObject(fields, level, 0) : {};
}
