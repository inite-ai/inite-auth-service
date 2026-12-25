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
