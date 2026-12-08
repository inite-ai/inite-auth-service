/**
 * The two manifest fields that let a product keep orgs itself, and what
 * they derive: customerLanePrefix (storefront orgs, issue #304) and
 * orgsPrefix (app orgs, issue #350). Each gives the client the
 * client_credentials grant and its one scope, never listed by hand. Split
 * out of manifest.ts, which re-exports the scopes.
 */
import type { ClientManifest } from './manifest';

/** The scope a lane client's machine token needs to keep its storefront orgs (issue #304). */
export const CUSTOMER_LANE_ORGS_SCOPE = 'customer-lane:orgs';
/** The scope a product's machine token needs to keep its app orgs (issue #350). */
export const APP_ORGS_SCOPE = 'orgs:manage';
/** manifest.ts MACHINE_GRANTS: the client also calls auth as itself. */
const ORGS_GRANTS = ['client_credentials'] as const;
/** An org prefix: lower-case letters and digits, ending in a dash ("shop-"). */
const ORG_PREFIX = /^[a-z][a-z0-9]{1,15}-$/;

export interface OrgsDerived {
  prefix: string | null;
  grants: readonly string[];
  scopes: string[];
}
const NONE: OrgsDerived = { prefix: null, grants: [], scopes: [] };

/** A lane client with a prefix keeps its own storefront orgs. Else nothing. */
export function storefrontOrgsOf(m: ClientManifest): OrgsDerived {
  const prefix = m.customerLane === true && m.customerLanePrefix ? m.customerLanePrefix : null;
  return prefix ? { prefix, grants: ORGS_GRANTS, scopes: [CUSTOMER_LANE_ORGS_SCOPE] } : NONE;
}

/** A product with orgsPrefix keeps its own app orgs, lane or not. Else nothing. */
export function appOrgsOf(m: ClientManifest): OrgsDerived {
  return m.orgsPrefix ? { prefix: m.orgsPrefix, grants: ORGS_GRANTS, scopes: [APP_ORGS_SCOPE] } : NONE;
}

/** Two prefixes overlap when one slug could start with both ("club-" and "club-x-"). */
export function overlaps(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

const listedScopes = (m: ClientManifest) => [...(m.scopes ?? []), ...(m.overrides?.scopes ?? [])];

/** customerLanePrefix: only on a lane client, well-formed; the orgs scope only derived, never listed. */
export function laneProblems(m: ClientManifest): string[] {
  const out: string[] = [];
  if (m.customerLanePrefix !== undefined) {
    if (m.customerLane !== true) out.push('customerLanePrefix is only for a customerLane client');
    if (!ORG_PREFIX.test(m.customerLanePrefix)) out.push('customerLanePrefix is lower-case letters and digits ending in "-" (e.g. "shop-")');
  }
  if (listedScopes(m).includes(CUSTOMER_LANE_ORGS_SCOPE)) out.push(`${CUSTOMER_LANE_ORGS_SCOPE} comes from customerLanePrefix; do not list it`);
  return out;
}

/** orgsPrefix: well-formed, apart from the storefront prefix; orgs:manage only derived, never listed. */
export function appOrgsProblems(m: ClientManifest): string[] {
  const out: string[] = [];
  if (m.orgsPrefix !== undefined) {
    if (!ORG_PREFIX.test(m.orgsPrefix)) out.push('orgsPrefix is lower-case letters and digits ending in "-" (e.g. "edu-")');
    if (m.customerLanePrefix && overlaps(m.orgsPrefix, m.customerLanePrefix)) out.push('orgsPrefix and customerLanePrefix must not overlap');
  }
  if (listedScopes(m).includes(APP_ORGS_SCOPE)) out.push(`${APP_ORGS_SCOPE} comes from orgsPrefix; do not list it`);
  return out;
}

/**
 * Prefixes keep products' storefront orgs and app orgs apart
 * (Organization.slug is family-wide unique): every customerLanePrefix and
 * orgsPrefix is another client's neither exactly nor by overlap. One
 * client's own two are checked by appOrgsProblems.
 */
export function prefixProblems(manifests: ClientManifest[]): string[] {
  const problems: string[] = [];
  const seen: { prefix: string; clientId: string }[] = [];
  for (const m of manifests) {
    for (const field of ['customerLanePrefix', 'orgsPrefix'] as const) {
      const prefix = m[field];
      if (!prefix) continue;
      const other = seen.find((s) => s.clientId !== m.clientId && overlaps(s.prefix, prefix));
      if (other?.prefix === prefix) problems.push(`${m.clientId}.json: ${field} "${prefix}" is already ${other.clientId}'s`);
      else if (other) problems.push(`${m.clientId}.json: ${field} "${prefix}" overlaps ${other.clientId}'s "${other.prefix}"`);
      seen.push({ prefix, clientId: m.clientId });
    }
  }
  return problems;
}
