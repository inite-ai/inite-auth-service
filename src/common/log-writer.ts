import { redactFields, redactText, type LogLevel } from './log-redact';
import { requestContext } from './request-context';

export type { LogLevel } from './log-redact';

export interface LogRecord {
  level: LogLevel;
  /** The logger's name: the class or module that wrote the record. */
  context?: string;
  msg: string;
  fields?: Record<string, unknown>;
  stack?: string;
}

/** The record's own keys. A field of the same name is written as `field_<name>`. */
const RESERVED = new Set([
  'stream',
  'ts',
  'level',
  'context',
  'msg',
  'requestId',
  'traceId',
  'stack',
]);

const isProduction = (): boolean => process.env.NODE_ENV === 'production';

/**
 * One record as one line of JSON. `stream` is `app` for every record written
 * here (security events carry `security_event`, security-events/emit.ts), so
 * a log shipper selects a stream by that field. The request id and, when the
 * caller sent a `traceparent`, the trace id come from the request context.
 * A stack trace stays inside the line: JSON escapes its line breaks.
 */
export function logLine(record: LogRecord, at: Date = new Date()): string {
  const request = requestContext.get();
  const line: Record<string, unknown> = {
    stream: 'app',
    ts: at.toISOString(),
    level: record.level,
    ...(record.context ? { context: redactText(record.context, true) } : {}),
    msg: redactText(record.msg, true),
    ...(request?.requestId ? { requestId: redactText(request.requestId, true) } : {}),
    ...(request?.traceId ? { traceId: request.traceId } : {}),
  };
  for (const [key, value] of Object.entries(redactFields(record.fields, record.level))) {
    line[RESERVED.has(key) ? `field_${key}` : key] = value;
  }
  if (record.stack) line.stack = redactText(record.stack);
  return JSON.stringify(line);
}

const MARK: Record<LogLevel, string> = {
  fatal: '❌',
  error: '❌',
  warn: '⚠️',
  info: '📋',
  debug: '🔍',
  verbose: '📝',
};

function consoleFor(level: LogLevel): (...args: unknown[]) => void {
  if (level === 'error' || level === 'fatal') return (...args) => console.error(...args);
  if (level === 'warn') return (...args) => console.warn(...args);
  // `console` has no `verbose`; Nest routes it to `debug` as well.
  if (level === 'debug' || level === 'verbose') return (...args) => console.debug(...args);
  return (...args) => console.log(...args);
}

/** Outside production: a line a person reads, with the same redaction. */
function writePretty(record: LogRecord): void {
  const emit = consoleFor(record.level);
  const fields = redactFields(record.fields, record.level);
  const head = `${MARK[record.level]} ${record.context ? `[${record.context}]` : ''} ${redactText(record.msg, true)}`;
  if (Object.keys(fields).length > 0) emit(head, fields);
  else emit(head);
  if (record.stack) emit(redactText(record.stack));
}

/**
 * The one writer of application log records. In production: one JSON object
 * per line on stdout, whatever the level. Never throws: a record that cannot
 * be written must not fail what it describes.
 */
export function writeLog(record: LogRecord): void {
  try {
    if (isProduction()) process.stdout.write(`${logLine(record)}\n`);
    else writePretty(record);
  } catch {
    // Dropped: logging is not allowed to break the caller.
  }
}
