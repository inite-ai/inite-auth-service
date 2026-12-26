/**
 * The parts of a moment in UTC, for a language to put in its own order.
 * Written out here instead of asked of `Intl`: what `Intl` prints for a
 * language changes between ICU releases, and a mail should not.
 */
export function utcParts(at: Date): { day: number; month: number; year: number; time: string } {
  const two = (n: number): string => String(n).padStart(2, '0');
  return {
    day: at.getUTCDate(),
    month: at.getUTCMonth(),
    year: at.getUTCFullYear(),
    time: `${two(at.getUTCHours())}:${two(at.getUTCMinutes())}`,
  };
}
