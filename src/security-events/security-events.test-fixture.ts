import type { SecurityEventRecord } from './catalogue';
import { resetSecurityEventSinks, type SecurityEventSinks } from './emit';

export interface CapturedSecurityEvents {
  /** The JSON lines as they would reach stdout. */
  lines: string[];
  /** The rows as they would reach the table. */
  records: SecurityEventRecord[];
  /** The lines, parsed. */
  parsed(): Array<Record<string, unknown>>;
  restore(): void;
}

/**
 * For unit tests: collect what the emitter writes and stores instead of
 * printing it, with nothing else connected. Call `restore()` afterwards.
 */
export function captureSecurityEvents(
  more: Pick<SecurityEventSinks, 'count'> = {},
): CapturedSecurityEvents {
  const lines: string[] = [];
  const records: SecurityEventRecord[] = [];
  resetSecurityEventSinks({
    write: (line) => void lines.push(line),
    persist: (record) => {
      records.push(record);
      return Promise.resolve();
    },
    ...more,
  });
  return {
    lines,
    records,
    parsed: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>),
    restore: () => resetSecurityEventSinks(),
  };
}

/**
 * For unit tests of a must-write change (must-write.ts): give a mocked
 * Prisma the interactive transaction (run against the same mock) and the
 * `security_events` insert, whose calls are the rows written with the change.
 */
export function withChangeTransaction<T extends object>(
  prisma: T,
): T & { $transaction: jest.Mock; securityEvent: { create: jest.Mock } } {
  const mock = prisma as T & { $transaction: jest.Mock; securityEvent: { create: jest.Mock } };
  mock.securityEvent = { ...(mock.securityEvent ?? {}), create: jest.fn(async () => ({})) };
  const batch = mock.$transaction as jest.Mock | undefined;
  mock.$transaction = jest.fn(async (run: unknown) =>
    typeof run === 'function'
      ? (run as (tx: T) => Promise<unknown>)(mock)
      : batch
        ? (batch(run) as unknown)
        : Promise.all(run as Promise<unknown>[]),
  );
  return mock;
}

/** The events a must-write change inserted through a mock from `withChangeTransaction`. */
export function writtenEvents(prisma: {
  securityEvent: { create: jest.Mock };
}): SecurityEventRecord[] {
  return prisma.securityEvent.create.mock.calls.map(
    ([arg]) => (arg as { data: SecurityEventRecord }).data,
  );
}
