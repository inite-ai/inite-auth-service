import { createHash } from 'node:crypto';

/**
 * The revocation feed: what every resource server needs to know to refuse a
 * token this server signed before the token runs out.
 *
 * A signed access token is good until its `exp`; nothing about it changes
 * when the account behind it is disabled. The feed is the other half: a small
 * list of "not valid before" moments, by subject and by client. A resource
 * server keeps the list in memory, refreshes it every few seconds
 * (oauth/oauth-revocations.controller.ts), and refuses a token whose `iat` is
 * earlier than the moment listed for its `sub`, its `client_id`, or the client
 * acting in `act`.
 *
 * One rule on the reading side, for every reason: **refused when
 * `iat < nbf`**, both in seconds. The writing side picks `nbf`:
 *
 *  - an account is disabled, a client is suspended: the second after now.
 *    Nothing is issued to either while the state holds, so every token
 *    there is, the ones signed this very second included, is behind it;
 *  - an account's sessions are ended and it goes on (password reset or
 *    change, e-mail change, an operator's revoke-sessions): this second. The
 *    sign-in that follows in the same second is not behind it.
 *
 * A key is never the identifier itself: an entry names
 * `sha256("<kind>:<identifier>")`. A reader holds the token, so it hashes the
 * token's own `sub` and compares; the list alone names nobody, which is what
 * lets it be read the way the JWKS is.
 */
export type RevocationKind = 'sub' | 'client';

export type RevocationReason = 'account_disabled' | 'sessions_ended' | 'client_suspended';

export interface RevocationEntry {
  /** What the hash is of: a token's `sub`, or a client id. */
  k: RevocationKind;
  /** sha256 hex of `<kind>:<identifier>`. */
  h: string;
  /** Seconds. A token of this subject or client with `iat < nbf` is refused. */
  nbf: number;
  reason: RevocationReason;
}

export interface RevocationPage {
  /** Changes when the list was rebuilt: a reader's cursor from another epoch is answered in full. */
  epoch: string;
  /** Pass back as `since` to get only what changed after this page. */
  cursor: string;
  /** True when the page starts from nothing: the reader replaces what it held. */
  reset: boolean;
  /** True when more entries wait behind this page: ask again at once. */
  more: boolean;
  /** How often a reader asks (REVOCATION_FEED_POLL). */
  poll_seconds: number;
  /** How long a reader that cannot ask keeps admitting where it must not guess (REVOCATION_FEED_FAIL_CLOSED_AFTER). */
  fail_closed_after_seconds: number;
  entries: RevocationEntry[];
}

/** The stored half of an entry, under its member name `<kind>:<hash>`. */
export interface StoredMark {
  nbf: number;
  reason: RevocationReason;
  /** When it was written, ms: what pruning reads. */
  at: number;
}

export function revocationHash(kind: RevocationKind, identifier: string): string {
  return createHash('sha256').update(`${kind}:${identifier}`).digest('hex');
}

export function memberOf(kind: RevocationKind, identifier: string): string {
  return `${kind}:${revocationHash(kind, identifier)}`;
}

/** `nbf` for a state under which nothing more is issued: every token so far is behind it. */
export function nbfClosing(nowMs: number): number {
  return Math.floor(nowMs / 1000) + 1;
}

/** `nbf` for an account that goes on: what it signs in with this second stays good. */
export function nbfContinuing(nowMs: number): number {
  return Math.floor(nowMs / 1000);
}

const REASONS: ReadonlySet<string> = new Set([
  'account_disabled',
  'sessions_ended',
  'client_suspended',
]);

/** A stored member and its value as a feed entry, or null for anything malformed. */
export function entryOf(member: string, raw: string | null): RevocationEntry | null {
  const [k, h] = member.split(':');
  if ((k !== 'sub' && k !== 'client') || !/^[0-9a-f]{64}$/.test(h ?? '') || !raw) return null;
  try {
    const mark = JSON.parse(raw) as Partial<StoredMark>;
    if (typeof mark.nbf !== 'number' || !REASONS.has(String(mark.reason))) return null;
    return { k, h: h!, nbf: mark.nbf, reason: mark.reason as RevocationReason };
  } catch {
    return null;
  }
}

/** `<epoch>.<sequence>`; anything else, or another epoch, reads from the start. */
export function readCursor(since: string | undefined, epoch: string): number {
  const match = /^([A-Za-z0-9_-]{8,64})\.(\d{1,15})$/.exec(since ?? '');
  return match && match[1] === epoch ? Number(match[2]) : 0;
}

export function writeCursor(epoch: string, sequence: number): string {
  return `${epoch}.${sequence}`;
}
