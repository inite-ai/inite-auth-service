import { HttpException } from '@nestjs/common';
import type { RefusalReason } from '../common/problem/refusal-reasons';
import type { SecurityEventDetails } from './catalogue';
import { emitSecurityEvent } from './emit';
import { reasonOfRefusal } from './reasons';

/**
 * A grant the token endpoint refused, as one `token.refused` event.
 *
 * The answer a client reads says little on purpose (`invalid_grant` for a
 * code that was replayed, one whose verifier did not match and one nobody
 * issued). What the server knows is noted beside the exception where it is
 * thrown, never in it, so the body stays what it was: the reason of the
 * closed set, the account when one is known, and whether the throw site
 * already wrote an event of its own. The token endpoint reads the note once,
 * where every grant's refusal passes (oauth/token.controller.ts).
 */
export interface TokenRefusalNote {
  reason?: RefusalReason;
  /** Whose grant it was, when the server got far enough to know. */
  userId?: string | null;
  /** The throw site wrote the event itself (a refresh reuse, a DPoP proof, an account without an address). */
  recorded?: boolean;
  details?: SecurityEventDetails;
}

const notes = new WeakMap<object, TokenRefusalNote>();

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

/** Note what a refusal is. A later note adds to an earlier one and never replaces what it said. */
export function tokenRefusal<T>(exception: T, note: TokenRefusalNote): T {
  if (isObject(exception)) notes.set(exception, { ...note, ...defined(notes.get(exception)) });
  return exception;
}

function defined(note: TokenRefusalNote | undefined): TokenRefusalNote {
  if (!note) return {};
  return Object.fromEntries(
    Object.entries(note).filter(([, value]) => value !== undefined && value !== null),
  );
}

/** The refusal already has its event (`token.refresh.reuse_detected`, a `token.failed.*` audit). */
export function refusalRecorded<T>(exception: T): T {
  return tokenRefusal(exception, { recorded: true });
}

/** For `.catch(...)`: whatever is thrown past this point is about this account. Rethrows. */
export function aboutAccount(userId: string): (exception: unknown) => never {
  return (exception) => {
    throw tokenRefusal(exception, { userId });
  };
}

export function tokenRefusalNote(exception: unknown): TokenRefusalNote | undefined {
  return isObject(exception) ? notes.get(exception) : undefined;
}

/**
 * RFC 8628 §3.5: a device that polls before the person decided, or too
 * fast, is answered and asks again. Neither is a refusal of a grant.
 */
const POLLING_ANSWERS: ReadonlySet<RefusalReason> = new Set(['authorization_pending', 'slow_down']);

export interface RefusedGrant {
  /** `authorization_code`, `refresh_token` or `device_code`. */
  grant: string;
  /** The client that authenticated at the token endpoint. */
  clientId: string;
}

/**
 * Write the event of a refused grant, once. Returns the reason it was
 * written under, or null when there is nothing to write: the exception is
 * not a refusal (a fault of the server, a rate limit, a polling answer), or
 * its event exists already.
 */
export function recordTokenRefusal(
  exception: unknown,
  refused: RefusedGrant,
): RefusalReason | null {
  const reason = reasonToRecord(exception);
  if (!reason) return null;
  const note = tokenRefusalNote(exception);
  const userId = note?.userId ?? null;
  emitSecurityEvent({
    event: 'token.refused',
    reason,
    clientId: refused.clientId,
    subjectUserId: userId,
    // As a `token.failed.*` audit is mapped (audit-mapping.ts): the person
    // through the client when the grant names one, else the client itself.
    actor: userId
      ? { kind: 'person', userId, clientId: refused.clientId }
      : { kind: 'machine', clientId: refused.clientId },
    details: { ...note?.details, grant: refused.grant },
  });
  return reason;
}

/** The reason of a refusal that still needs its event, or null. */
function reasonToRecord(exception: unknown): RefusalReason | null {
  if (!(exception instanceof HttpException)) return null;
  const status = exception.getStatus();
  if (status < 400 || status >= 500 || status === 429) return null;
  const note = tokenRefusalNote(exception);
  if (note?.recorded) return null;
  const reason = note?.reason ?? reasonOfRefusal(exception);
  return POLLING_ANSWERS.has(reason) ? null : reason;
}
