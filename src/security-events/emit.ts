import { SECURITY_EVENTS, type SecurityEvent, type SecurityEventRecord } from './catalogue';
import { toSecurityEventRecord } from './security-event-record';
import { currentAttempt } from './attempt';

/** Where an event goes. The line is always written; the rest is connected by SecurityEventsService. */
export interface SecurityEventSinks {
  /** One line of JSON on stdout: what the log shipper carries off the host. */
  write: (line: string) => void;
  /** The `security_events` table. Rejections are counted, never thrown at the caller. */
  persist?: (record: SecurityEventRecord) => Promise<unknown>;
  count?: (record: SecurityEventRecord) => void;
  /**
   * A row that was not stored. `lost`: the action went on and only the log
   * line exists. `change_rolled_back`: the row was to be written with a
   * change (must-write.ts), and the change was not made.
   */
  persistFailed?: (record: SecurityEventRecord, error: unknown, effect: WriteFailureEffect) => void;
}

export type WriteFailureEffect = 'lost' | 'change_rolled_back';

const toStdout = (line: string): void => void process.stdout.write(`${line}\n`);
let sinks: SecurityEventSinks = { write: toStdout };

/** Connect (or, in a test, replace) the sinks. Returns the previous ones. */
export function connectSecurityEventSinks(next: Partial<SecurityEventSinks>): SecurityEventSinks {
  const previous = sinks;
  sinks = { ...sinks, ...next };
  return previous;
}

/** The sinks as connected now, for the must-write path (must-write.ts). */
export function securityEventSinks(): SecurityEventSinks {
  return sinks;
}

export function resetSecurityEventSinks(to: SecurityEventSinks = { write: toStdout }): void {
  sinks = to;
  seen.clear();
}

/** The log line of an event: its record, marked so a shipper can select the stream. */
export function securityEventLine(record: SecurityEventRecord, at: Date = new Date()): string {
  return JSON.stringify({ stream: 'security_event', ts: at.toISOString(), ...record });
}

/**
 * The volume rule. One request writes at most one row about its attempt
 * (the interceptor skips its own when a more specific refusal was written),
 * and an event the catalogue marks `sampled: N` is written at most N times a
 * minute for one event, door and network (/24 or /64): 10 for what a guard
 * or a limit refuses, 120 for attempts a door answered. Past that it is
 * counted on /metrics and not written, so a flood from one network cannot
 * fill the table, while a wave from many networks is recorded request by
 * request. An event that lists `sampledReasons` is held to its number for
 * those reasons only.
 */
const SAMPLE_WINDOW_MS = 60_000;
const SAMPLE_KEYS_MAX = 10_000;
const seen = new Map<string, { since: number; count: number }>();

function overSample(record: SecurityEventRecord, now: number): boolean {
  const { sampled: perWindow, sampledReasons } = SECURITY_EVENTS[record.event];
  if (!perWindow) return false;
  if (sampledReasons && !sampledReasons.includes(record.reason ?? '')) return false;
  const key = `${record.event}|${record.door ?? ''}|${record.ipNet ?? 'none'}`;
  const entry = seen.get(key);
  if (!entry || now - entry.since >= SAMPLE_WINDOW_MS) {
    if (seen.size >= SAMPLE_KEYS_MAX) seen.clear();
    seen.set(key, { since: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > perWindow;
}

/**
 * The best-effort emitter: the event is counted, written as a JSON line, and
 * stored. Never throws and never waits for the database, so recording an
 * event cannot fail or slow what it records. That is right for what there is
 * much of (sign-ins, tokens, refusals). A change to an account, a client, a
 * privilege or the configuration is written with the change instead, and
 * fails it when it cannot be written: `changeWithSecurityEvents`
 * (must-write.ts).
 */
export function emitSecurityEvent(event: SecurityEvent): void {
  try {
    const record = toSecurityEventRecord(event);
    sinks.count?.(record);
    // The door's own refusal row is not written beside this one (attempt.ts).
    const meta = SECURITY_EVENTS[record.event];
    if (meta.attempt && record.outcome !== 'success') {
      const note = currentAttempt();
      if (note) note.refusalRecorded = true;
    }
    if (overSample(record, Date.now())) return;
    sinks.write(securityEventLine(record));
    sinks.persist?.(record).catch((error: unknown) => sinks.persistFailed?.(record, error, 'lost'));
  } catch {
    // An event that cannot be built is dropped: the action it describes goes on.
  }
}
