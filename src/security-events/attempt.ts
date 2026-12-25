import { requestContext } from '../common/request-context';
import type { RefusalReason } from '../common/problem/refusal-reasons';

/**
 * What the request in flight is trying, as the code that handles it learns
 * it: which identifier was typed, which account that is, and why it was
 * refused. Kept on the request's own context (request-context.ts) and read
 * when the request's security event is written. It never leaves the server:
 * nothing here is in a response, and the address is only ever written as a
 * keyed hash and its domain (identifier-hash.ts).
 */
export interface AttemptNote {
  /** The address the attempt names, as typed. Memory only. */
  email?: string | null;
  /** A wallet address, when that is the identifier. Memory only. */
  wallet?: string | null;
  /** The account the identifier resolves to, also when the attempt is refused. */
  userId?: string | null;
  /** Why it was refused, when the answer itself does not say (a door that answers the same to everybody). */
  reason?: RefusalReason;
  /** A refusal event of this request has been written: the door's own is not written as well. */
  refusalRecorded?: boolean;
}

/** Add to what is known about the current attempt. Outside a request it does nothing. */
export function noteAttempt(patch: Omit<AttemptNote, 'refusalRecorded'>): void {
  const ctx = requestContext.get();
  if (!ctx) return;
  const note: AttemptNote = (ctx.attempt ??= {});
  if (patch.email) note.email = patch.email;
  if (patch.wallet) note.wallet = patch.wallet;
  if (patch.userId) note.userId = patch.userId;
  if (patch.reason) note.reason = patch.reason;
}

export function currentAttempt(): AttemptNote | undefined {
  return requestContext.get()?.attempt;
}
