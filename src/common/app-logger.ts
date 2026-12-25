import type { LoggerService as NestLoggerService } from '@nestjs/common';
import { writeLog, type LogLevel, type LogRecord } from './log-writer';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Error);

function describe(message: unknown): Pick<LogRecord, 'msg' | 'fields' | 'stack'> {
  if (typeof message === 'string') return { msg: message };
  if (message instanceof Error) return { msg: message.message, stack: message.stack };
  if (isRecord(message)) return { msg: 'object', fields: message };
  return { msg: String(message) };
}

/**
 * Nest's `Logger` passes `(message, ...extra, context)`: the context is the
 * last argument when it is a string. Of what is left, an object joins the
 * fields, an `Error` gives its stack, and text is the stack for `error`
 * (Nest's `error(message, stack?, context?)`) or joins the message otherwise.
 */
export function nestRecord(level: LogLevel, message: unknown, optional: unknown[]): LogRecord {
  const rest = optional.filter((item) => item !== undefined && item !== null);
  const last = rest[rest.length - 1];
  const context = typeof last === 'string' ? (rest.pop() as string) : undefined;
  const record: LogRecord = { level, context, ...describe(message) };
  const takesStack = level === 'error' || level === 'fatal';
  for (const extra of rest) {
    if (isRecord(extra)) record.fields = { ...record.fields, ...extra };
    else if (extra instanceof Error) record.stack ??= extra.stack ?? extra.message;
    else if (takesStack && typeof extra === 'string' && !record.stack) record.stack = extra;
    else record.msg = `${record.msg} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`;
  }
  return record;
}

/**
 * The application-level Nest logger: every `new Logger(X.name)` call and
 * Nest's own start-up lines go to the same writer as `createLogger`
 * (log-writer.ts), so they share one line shape and one redaction step.
 */
export class AppLogger implements NestLoggerService {
  log(message: unknown, ...optional: unknown[]): void {
    writeLog(nestRecord('info', message, optional));
  }

  error(message: unknown, ...optional: unknown[]): void {
    writeLog(nestRecord('error', message, optional));
  }

  warn(message: unknown, ...optional: unknown[]): void {
    writeLog(nestRecord('warn', message, optional));
  }

  debug(message: unknown, ...optional: unknown[]): void {
    writeLog(nestRecord('debug', message, optional));
  }

  verbose(message: unknown, ...optional: unknown[]): void {
    writeLog(nestRecord('verbose', message, optional));
  }

  fatal(message: unknown, ...optional: unknown[]): void {
    writeLog(nestRecord('fatal', message, optional));
  }
}
