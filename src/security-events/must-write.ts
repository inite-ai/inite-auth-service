import { ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { SECURITY_EVENTS, type SecurityEvent, type SecurityEventRecord } from './catalogue';
import { securityEventLine, securityEventSinks } from './emit';
import { toSecurityEventRecord } from './security-event-record';
import { securityEventRow } from './security-events.store';

/** What a change is made through: the transaction its event row is written in. */
export type ChangeTx = Prisma.TransactionClient;

/** PrismaService, or anything that opens an interactive transaction. */
export interface ChangeDb {
  $transaction<T>(run: (tx: ChangeTx) => Promise<T>): Promise<T>;
}

/**
 * The change was not made because its security event could not be stored.
 * 503: nothing is wrong with the request, and it can be sent again.
 */
export class SecurityEventNotWritten extends ServiceUnavailableException {
  constructor(readonly event: string) {
    super('The change was not made: its security event could not be recorded. Try again.');
  }
}

/**
 * Insert the row of a change-class event through the transaction the change
 * is made in. A failure is counted and thrown, so the transaction rolls back.
 * Nothing is counted or logged as having happened here: the caller does that
 * once the transaction has committed (`announceSecurityEvents`).
 */
export async function writeSecurityEventIn(
  tx: ChangeTx,
  event: SecurityEvent,
): Promise<SecurityEventRecord> {
  if (SECURITY_EVENTS[event.event].class !== 'change') {
    throw new Error(`${event.event} is not a change-class event: emit it best-effort`);
  }
  const record = toSecurityEventRecord(event);
  try {
    await tx.securityEvent.create({ data: securityEventRow(record) });
  } catch (error) {
    securityEventSinks().persistFailed?.(record, error, 'change_rolled_back');
    throw new SecurityEventNotWritten(record.event);
  }
  return record;
}

/** Count and log events whose rows are committed. Never throws: the change is made. */
export function announceSecurityEvents(records: SecurityEventRecord[]): void {
  const sinks = securityEventSinks();
  for (const record of records) {
    try {
      sinks.count?.(record);
      sinks.write(securityEventLine(record));
    } catch {
      // The row is stored; a sink that fails does not undo it.
    }
  }
}

/**
 * The must-write path. A change to a privilege, an account's state, a
 * credential, a client, a setting, or anything an operator does is made here:
 * `change` runs in one transaction, the events `eventsOf` names for its
 * result are inserted in the same transaction, and only then is it
 * committed. If a row cannot be inserted the change is rolled back and the
 * caller gets `SecurityEventNotWritten`: there is no such change without its
 * record. The log line and the metric follow the commit, so they never tell
 * of a change that was rolled back.
 *
 * `change` must write through `tx` only. What cannot be undone (a Redis
 * key, a message to another server) belongs after this call returns, or
 * must be harmless when the change did not happen.
 */
export async function changeWithSecurityEvents<T>(
  db: ChangeDb,
  change: (tx: ChangeTx) => Promise<T>,
  eventsOf: (result: T) => SecurityEvent | SecurityEvent[],
): Promise<T> {
  const { result, records } = await db.$transaction(async (tx) => {
    const made = await change(tx);
    const events = eventsOf(made);
    const written: SecurityEventRecord[] = [];
    for (const event of Array.isArray(events) ? events : [events]) {
      written.push(await writeSecurityEventIn(tx, event));
    }
    return { result: made, records: written };
  });
  announceSecurityEvents(records);
  return result;
}
