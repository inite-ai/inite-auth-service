/**
 * A query-string value as trimmed text no longer than `max`, or undefined
 * when it is absent, empty, or not a single string (a repeated parameter
 * arrives as an array).
 */
export function queryText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}
