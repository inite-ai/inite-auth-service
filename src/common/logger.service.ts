import { Injectable, LoggerService as NestLoggerService, Scope } from '@nestjs/common';
import { writeLog, type LogLevel as RecordLevel } from './log-writer';

interface LogContext {
  [key: string]: unknown;
}

export interface RequestLogInput {
  method: string;
  path: string;
  status: number;
  data?: LogContext;
}

interface PrintInput {
  level: RecordLevel;
  message: string;
  context?: LogContext | string;
  trace?: string;
}

/**
 * The logger a class holds under its own name (`createLogger('X')`), with
 * structured fields. Records go to the one writer (log-writer.ts): a JSON
 * line with the request id in production, a readable line elsewhere, the
 * fields and the text redacted in both (log-redact.ts).
 */
@Injectable({ scope: Scope.TRANSIENT })
export class LoggerService implements NestLoggerService {
  private context?: string;
  private readonly isDev = process.env.NODE_ENV !== 'production';

  setContext(context: string) {
    this.context = context;
  }

  log(message: string, context?: LogContext | string) {
    this.print({ level: 'info', message, context });
  }

  error(message: string, trace?: string, context?: LogContext | string) {
    this.print({ level: 'error', message, context, trace });
  }

  warn(message: string, context?: LogContext | string) {
    this.print({ level: 'warn', message, context });
  }

  debug(message: string, context?: LogContext | string) {
    if (this.isDev) {
      this.print({ level: 'debug', message, context });
    }
  }

  verbose(message: string, context?: LogContext | string) {
    if (this.isDev) {
      this.print({ level: 'verbose', message, context });
    }
  }

  // OAuth specific logging methods
  oauth(action: string, data?: LogContext) {
    this.log(`🔐 [OAuth] ${action}`, data);
  }

  auth(action: string, data?: LogContext) {
    this.log(`🔑 [Auth] ${action}`, data);
  }

  session(action: string, data?: LogContext) {
    this.log(`🍪 [Session] ${action}`, data);
  }

  request(input: RequestLogInput) {
    const { method, path, status, data } = input;
    const emoji = status >= 400 ? '❌' : '✅';
    this.log(`${emoji} [${method}] ${path} - ${status}`, data);
  }

  private print(input: PrintInput) {
    const { level, context, message, trace } = input;
    writeLog({
      level,
      context: typeof context === 'string' ? context : this.context,
      msg: message,
      fields: typeof context === 'object' ? context : undefined,
      stack: trace,
    });
  }
}

// Factory function for creating logger with context
export function createLogger(context: string): LoggerService {
  const logger = new LoggerService();
  logger.setContext(context);
  return logger;
}
