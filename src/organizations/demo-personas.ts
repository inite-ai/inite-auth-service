import { DEMO_EMAIL_DOMAIN, DEMO_ORG_ROLES, DEMO_PERSONAS, type DemoOrgRole, type DemoPersona } from './demo-tenant';

/**
 * The demo personas a product declares (25.12.2026).
 *
 * The family's demo had three people (demo-tenant.ts): an owner, a manager
 * and a staff member. A product with other roles (a clinic's nurse and
 * receptionist, an agency's partner agent) could not show them. A product
 * now lists its personas in its client's registration, `demoPersonas` in
 * clients/<id>.json, kept on the client's row:
 *
 *   "demoPersonas": [
 *     { "key": "owner",        "orgRole": "owner",  "name": "Ana Demo" },
 *     { "key": "manager",      "orgRole": "admin",  "name": "Bruno Demo" },
 *     { "key": "nurse",        "orgRole": "member", "name": "Dora Demo" },
 *     { "key": "receptionist", "orgRole": "member", "name": "Elisa Demo" }
 *   ]
 *
 * What an entry is, and all it is: a key, the role its account holds in the
 * demo org, and a name. The product's own role for the persona (nurse,
 * accountant) is the product's business: its demo seed gives the persona's
 * account that role in its own tenant row, and its gates read it there. So
 * nothing here names a product's role, a scope, a platform role or another
 * org: an entry has no field that could.
 *
 * The rules:
 *   1. A client with no declaration offers the family's three, as before.
 *   2. A client with a declaration offers exactly the keys it lists. A key
 *      outside the list is refused, the family's three included.
 *   3. `owner`, `manager` and `staff` in a declaration are the family's
 *      accounts (Ana, Bruno, Carla) with the org role they always had; an
 *      entry cannot give one of them another.
 *   4. Any other key is an account of that client alone,
 *      `<key>.<product>@demo.invalid`, marked with the client's id: another
 *      client's declaration of the same key is another account.
 *   5. At most DEMO_PERSONAS_PER_CLIENT_MAX entries; a key is a slug; the org
 *      role is one of the four system roles; an unknown field, a repeated
 *      key or a malformed entry makes the whole declaration invalid, and a
 *      client whose stored declaration is invalid gets no demo at all.
 *
 * A persona's account exists once `seed-demo-org` has written it: the grant
 * reads rows and writes none.
 */

/** A key is a slug: `nurse`, `partner_agent`, `client-manager`. */
const DEMO_PERSONA_KEY = /^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)*$/;
const DEMO_PERSONA_KEY_MAX = 32;
export const DEMO_PERSONAS_PER_CLIENT_MAX = 12;
const DEMO_PERSONA_NAME_MAX = 60;

/** One entry of a client's `demoPersonas`. */
export interface DemoPersonaDeclaration {
  key: string;
  orgRole: DemoOrgRole;
  /** The account's display name ("Dora Demo"). */
  name: string;
}

const ENTRY_KEYS = new Set(['key', 'orgRole', 'name']);

export function isDemoPersonaKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= DEMO_PERSONA_KEY_MAX && DEMO_PERSONA_KEY.test(value);
}

const builtIn = (key: string): DemoPersona | undefined => DEMO_PERSONAS.find((p) => p.key === key);

/** No control characters, no markup: the name is shown in a product's header. */
const isPersonaName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value === value.trim() &&
  value.length <= DEMO_PERSONA_NAME_MAX &&
  /^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u.test(value);

function entryProblems(entry: unknown, index: number): string[] {
  const at = `demoPersonas[${index}]`;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [`${at} is not an object`];
  const e = entry as Record<string, unknown>;
  const out = Object.keys(e)
    .filter((k) => !ENTRY_KEYS.has(k))
    .map((k) => `${at} has an unknown field "${k}" (an entry is key, orgRole and name)`);
  if (!isDemoPersonaKey(e.key)) {
    out.push(`${at}.key must be a slug of at most ${DEMO_PERSONA_KEY_MAX} characters (like "nurse" or "partner_agent")`);
  }
  if (!(DEMO_ORG_ROLES as readonly unknown[]).includes(e.orgRole)) {
    out.push(`${at}.orgRole must be one of ${DEMO_ORG_ROLES.join(', ')}`);
  }
  if (!isPersonaName(e.name)) out.push(`${at}.name must be a person's name of at most ${DEMO_PERSONA_NAME_MAX} characters`);
  const family = typeof e.key === 'string' ? builtIn(e.key) : undefined;
  if (family && e.orgRole !== family.orgRole) {
    out.push(`${at}: "${family.key}" is the family's persona and holds ${family.orgRole}; another role needs another key`);
  }
  return out;
}

/** What is wrong with a `demoPersonas` value ([] when it is a declaration). */
export function demoPersonasProblems(value: unknown): string[] {
  if (!Array.isArray(value)) return ['demoPersonas must be a list'];
  if (value.length === 0) return ['demoPersonas lists at least one persona (leave it out for the family\'s three)'];
  if (value.length > DEMO_PERSONAS_PER_CLIENT_MAX) {
    return [`demoPersonas lists ${value.length} personas; at most ${DEMO_PERSONAS_PER_CLIENT_MAX}`];
  }
  const out = value.flatMap((entry, i) => entryProblems(entry, i));
  const seen = new Set<string>();
  for (const entry of value as { key?: unknown }[]) {
    const key = entry && typeof entry === 'object' ? entry.key : undefined;
    if (typeof key !== 'string') continue;
    if (seen.has(key)) out.push(`demoPersonas names "${key}" twice`);
    seen.add(key);
  }
  return out;
}

/** The declaration as stored: only the three fields, in a fixed order. Null when the value is not one. */
export function parseDemoPersonas(value: unknown): DemoPersonaDeclaration[] | null {
  if (demoPersonasProblems(value).length) return null;
  return (value as DemoPersonaDeclaration[]).map((e) => ({ key: e.key, orgRole: e.orgRole, name: e.name }));
}

/** `inite-health` → `health`: the product in a persona's address. */
function productOf(clientId: string): string {
  return clientId.replace(/^inite-/, '');
}

/** The address of a client's own persona: `nurse.health@demo.invalid`. */
export function demoPersonaEmail(clientId: string, key: string): string {
  return `${key}.${productOf(clientId)}@${DEMO_EMAIL_DOMAIN}`.toLowerCase();
}

/** A declaration's entry as the persona the grant issues for (rules 3 and 4). */
function personaOf(clientId: string, d: DemoPersonaDeclaration): DemoPersona {
  return builtIn(d.key) ?? { key: d.key, email: demoPersonaEmail(clientId, d.key), name: d.name, orgRole: d.orgRole, client: clientId };
}

/**
 * The personas a client may ask the demo grant for: the family's three
 * without a declaration, exactly the declared ones with it, and none (null)
 * when the stored declaration is not valid.
 */
export function clientDemoPersonas(client: { clientId: string; demoPersonas?: unknown }): readonly DemoPersona[] | null {
  if (client.demoPersonas === null || client.demoPersonas === undefined) return DEMO_PERSONAS;
  const declared = parseDemoPersonas(client.demoPersonas);
  return declared ? declared.map((d) => personaOf(client.clientId, d)) : null;
}

/** Every persona account the manifests ask for, the family's three first, each once. */
export function demoPersonaAccounts(clients: readonly { clientId: string; demoPersonas?: unknown }[]): DemoPersona[] {
  const byEmail = new Map<string, DemoPersona>(DEMO_PERSONAS.map((p) => [p.email, p]));
  for (const client of clients) {
    for (const persona of clientDemoPersonas(client) ?? []) byEmail.set(persona.email, persona);
  }
  return [...byEmail.values()];
}
