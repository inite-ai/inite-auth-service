import { AsyncLocalStorage } from 'node:async_hooks';
import type { AttemptNote } from './attempt-note';
import type { Locale } from './locale';

/**
 * Per-request data stored in AsyncLocalStorage so any code path
 * (services, audit log, error handlers) can pull the current
 * request's correlation ID without it being threaded through every
 * function signature.
 *
 * Populated by RequestContextMiddleware on every inbound HTTP
 * request. Returns undefined when no request is in flight (background
 * jobs, cron, tests).
 */
export interface RequestData {
  requestId: string;
  /** The W3C trace id of an inbound `traceparent`, when the caller sent a well-formed one. */
  traceId?: string;
  ip?: string;
  userAgent?: string;
  /** The language the request is made in (locale.ts), when it names one we have. */
  locale?: Locale;
  /** What this request is trying, for its security event (attempt-note.ts). */
  attempt?: AttemptNote;
}

const storage = new AsyncLocalStorage<RequestData>();

export const requestContext = {
  run<T>(data: RequestData, fn: () => T): T {
    return storage.run(data, fn);
  },
  get(): RequestData | undefined {
    return storage.getStore();
  },
  /** Convenience getter for the most-used field. */
  getRequestId(): string | undefined {
    return storage.getStore()?.requestId;
  },
  /** The language of the request in flight; null outside a request or when it names none. */
  getLocale(): Locale | null {
    return storage.getStore()?.locale ?? null;
  },
};

const TRACEPARENT = /^(?!ff)[0-9a-f]{2}-(?!0{32})([0-9a-f]{32})-(?!0{16})[0-9a-f]{16}-[0-9a-f]{2}$/;

/** The trace id of a W3C `traceparent` header value; undefined for anything malformed. */
export function traceIdOf(traceparent: unknown): string | undefined {
  return typeof traceparent === 'string' ? TRACEPARENT.exec(traceparent.trim())?.[1] : undefined;
}
