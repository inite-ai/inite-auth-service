import { demoPersonasProblems, parseDemoPersonas, type DemoPersonaDeclaration } from '../organizations/demo-personas';

/** What of a manifest the demo declaration is read from. */
interface DeclaresDemo {
  demoPersonas?: unknown;
  overrides?: { public?: unknown };
}

/** The row's `demoPersonas`: the declaration, or null for the family's three. */
export function demoPersonasOf(m: DeclaresDemo): DemoPersonaDeclaration[] | null {
  return m.demoPersonas === undefined ? null : parseDemoPersonas(m.demoPersonas);
}

/** The demo personas a product declares: a valid declaration, on a client the demo grant accepts. */
export function demoProblems(m: DeclaresDemo): string[] {
  if (m.demoPersonas === undefined) return [];
  const out = demoPersonasProblems(m.demoPersonas);
  if (m.overrides?.public === true) out.push('a public client has no demo: the demo grant takes a confidential client');
  return out;
}

/** A list of records in a fixed shape: the database returns a JSON column's keys in its own order. */
const canonical = (xs: unknown[]) =>
  JSON.stringify(xs.map((x) => (x && typeof x === 'object' ? Object.entries(x).sort(([a], [b]) => a.localeCompare(b)) : x)));
const isRecords = (xs: unknown[]) => xs.some((x) => x !== null && typeof x === 'object');

/** Is a row's stored value the one a manifest derives? */
export function sameValue(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return a === b;
  // Records (demoPersonas) are compared in order; names (scopes, grants) as sets.
  if (isRecords(a) || isRecords(b)) return canonical(a) === canonical(b);
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}
