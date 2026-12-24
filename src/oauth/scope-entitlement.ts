import {
  BILLING_SCOPES,
  FIRST_PARTY_SCOPES,
  STANDARD_SCOPES,
  WALLET_SCOPES,
} from './oauth-scopes.registry';
import { MACHINE_ONLY_SCOPES, PLATFORM_SCOPES } from './admin-scopes';
import { CUSTOMER_ROLE } from './customer-lane';

/**
 * A product scope is used inside an organisation.
 *
 * A client's `allowedScopes` says what the client may ask for; it says
 * nothing about the person who signed in through it. A product reads the
 * `org` claim as the tenant it works in, so a product scope in a token that
 * names no organisation opens a door with nothing behind it to account to.
 * The rule: a PERSON's token carries a product scope only when it also
 * names an organisation (an active membership, a personal workspace
 * included). Without one the scope is left out — the sign-in still
 * completes (RFC 6749 §3.3: the server may grant less; the response's
 * `scope` says what was granted).
 *
 * What is not a product scope, and so needs no organisation:
 *  - the identity scopes (OIDC baseline, `telegram`): they name the person;
 *  - the person's own wallet and billing account (`wallet:pay`,
 *    `billing:account`): the account is the person's, not a tenant's.
 * That list is the setting SCOPES_WITHOUT_ORGANISATION. Scopes with a rule
 * of their own (`admin`, the machine doors: admin-scopes.ts) are left to it.
 *
 * A storefront customer's organisation is not theirs to work in: a token
 * whose `org_role` is `customer` names the shop the person buys from, so it
 * keeps what a token without an organisation keeps and nothing else. That is
 * what the customer lane asks for (its clients list identity scopes only).
 * {@link worksInOrganisation} is the one place that says so.
 *
 * Machine tokens (client_credentials) have no person and never pass here.
 * The rule applies only while RBAC_TOKEN_CLAIMS_ENABLED is on: with it off
 * no token names an organisation and nothing reads one.
 */
export const PRODUCT_SCOPES_REQUIRE_ORGANISATION = 'PRODUCT_SCOPES_REQUIRE_ORGANISATION';
export const SCOPES_WITHOUT_ORGANISATION = 'SCOPES_WITHOUT_ORGANISATION';

export const DEFAULT_SCOPES_WITHOUT_ORGANISATION = [
  ...STANDARD_SCOPES,
  ...FIRST_PARTY_SCOPES,
  ...WALLET_SCOPES,
  ...BILLING_SCOPES,
].join(',');

/** Scopes another rule already decides (admin-scopes.ts). */
const OWN_RULE = new Set<string>([...PLATFORM_SCOPES, ...MACHINE_ONLY_SCOPES]);

interface SettingsReader {
  flag(key: string): boolean;
  value(key: string, fallback?: string): string;
}

const words = (text: string | null | undefined, separator: RegExp): string[] =>
  (text ?? '').split(separator).map((s) => s.trim()).filter(Boolean);

/**
 * Whether the organisation a token names is one the person works in: there
 * is one, and their role in it is not `customer`. Every reader of the rule
 * (the issuer, token exchange) asks here.
 */
export function worksInOrganisation(named: {
  org?: string | null;
  orgRole?: string | null;
}): boolean {
  return typeof named.org === 'string' && named.org.length > 0 && named.orgRole !== CUSTOMER_ROLE;
}

/** Whether the rule is in force (see the note on RBAC above). */
export function organisationRuleOn(settings: SettingsReader): boolean {
  return (
    settings.flag(PRODUCT_SCOPES_REQUIRE_ORGANISATION) && settings.flag('RBAC_TOKEN_CLAIMS_ENABLED')
  );
}

/** The scopes a token may carry without naming an organisation. */
export function scopesWithoutOrganisation(settings: SettingsReader): ReadonlySet<string> {
  return new Set(
    words(settings.value(SCOPES_WITHOUT_ORGANISATION, DEFAULT_SCOPES_WITHOUT_ORGANISATION), /[,\s]+/),
  );
}

/** The requested scopes that need an organisation in the token. */
export function organisationBoundScopes(
  scope: string | null | undefined,
  free: ReadonlySet<string>,
): string[] {
  return words(scope, /\s+/).filter((s) => !free.has(s) && !OWN_RULE.has(s));
}

/** Whether the request asks for anything that needs an organisation. */
export function asksForOrganisation(settings: SettingsReader, scope: string | null | undefined): boolean {
  return (
    organisationRuleOn(settings) &&
    organisationBoundScopes(scope, scopesWithoutOrganisation(settings)).length > 0
  );
}

export interface EntitledScope {
  /** What the token carries. */
  scope: string;
  /** What was asked for and left out because the person works in no organisation the token names. */
  dropped: string[];
}

/**
 * The scope a person's token carries, given whether it names an
 * organisation. Order is kept; nothing is ever added.
 */
export function entitledScope(
  settings: SettingsReader,
  scope: string | null | undefined,
  hasOrganisation: boolean,
): EntitledScope {
  const asked = words(scope, /\s+/);
  if (hasOrganisation || !organisationRuleOn(settings)) return { scope: asked.join(' '), dropped: [] };
  const dropped = new Set(organisationBoundScopes(scope, scopesWithoutOrganisation(settings)));
  return {
    scope: asked.filter((s) => !dropped.has(s)).join(' '),
    dropped: [...dropped],
  };
}

/**
 * The same rule for RFC 8693 token exchange, read from the subject token's
 * own claims: a person's token (it carries `userId`) that names no
 * organisation, or names one the person is only a customer of, passes no
 * product scope on. A machine subject is left as it is.
 */
export function exchangeableWithoutOrganisation(
  settings: SettingsReader,
  subject: Record<string, unknown>,
  scopes: string[],
): string[] {
  if (typeof subject.userId !== 'string') return scopes;
  const named = worksInOrganisation({
    org: typeof subject.org === 'string' ? subject.org : null,
    orgRole: typeof subject.org_role === 'string' ? subject.org_role : null,
  });
  const kept = new Set(words(entitledScope(settings, scopes.join(' '), named).scope, /\s+/));
  return scopes.filter((s) => kept.has(s));
}
