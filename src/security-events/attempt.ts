import { requestContext } from '../common/request-context';
import type { AttemptNote } from '../common/attempt-note';

export type { AttemptNote };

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
