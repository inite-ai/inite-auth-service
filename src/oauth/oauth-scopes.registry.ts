/**
 * Central registry of OAuth scopes this IdP understands. Single source of
 * truth for discovery (`scopes_supported`), RFC 7591 dynamic registration
 * and provisioning scripts — vertical scope lists previously lived only in
 * test fixtures and in each vertical's own repo.
 *
 * Scope semantics are enforced by the resource server that owns the
 * audience; the IdP's job is to advertise them and to decide what a client
 * may be granted. Every grant filters through the per-client `allowedScopes`
 * allow-list: the M2M grants strictly, the user grants (authorization_code,
 * refresh_token, device_code) with the OIDC baseline on top, and a
 * dynamically registered client is capped to {@link dcrSupportedScopes}
 * instead (see {@link permittedScopes}).
 */

import { isMetadataDocumentClientId } from './client-id-url';

/** OIDC baseline advertised in discovery. */
export const STANDARD_SCOPES = ['openid', 'profile', 'email', 'offline_access'] as const;

/**
 * inite-brain-service (audience `brain`). Mirrors `BrainScope` in the brain
 * repo (src/auth/api-key.types.ts) — keep the two lists in sync. The
 * admin-level ones are named in ADMIN_LEVEL_SCOPES (admin-scopes.ts): a user
 * token carries them only for an owner/admin of its org.
 */
export const BRAIN_SCOPES = [
  'brain:read',
  'brain:write',
  'brain:admin',
  'brain:read_pii',
  // Erases one person (forget, affect erase, consent withdrawal) and nothing
  // else: a product backend's GDPR path without brain:admin (brain #948).
  'brain:erase',
  // Reads and sets the retention window of the token's own tenant
  // (GET/PUT /v1/admin/retention) and nothing else (Brain 2.16.0).
  'brain:retention',
  // Forgets one entity or one person in the token's own tenant
  // (POST /v1/entities/:id/forget, /v1/users/:userId/forget) and nothing
  // else: the operator's erasure without brain:admin (Brain 2.16.0).
  'brain:forget',
  // Acts for the client's CHILD tenants in Brain: with X-Brain-Child-Tenant a
  // request runs in `<companyId>__<child>`, and the client may drop a child
  // whole. Brain derives the parent from the token's own tenant, so it
  // reaches only that client's children (brain #970, ADR 0001). For the
  // machine clients of B2B products (one Brain tenant per client company).
  'brain:tenants',
  'registry:publish',
  'indexer:write',
] as const;

/**
 * www.mikefluff.com's MCP server (resource `https://www.mikefluff.com/mcp`).
 * An agent acting for a person: `mikefluff:purchase` opens a book checkout
 * in that person's account (they still confirm the payment),
 * `mikefluff:booking` books a call in their name, `mikefluff:discuss`
 * comments in a chapter's discussion or emails the author a note in their
 * name, and `mikefluff:author` opens the author's inbox (the MCP server
 * also checks the account is the author's). Enforced by the MCP server.
 */
export const MIKEFLUFF_SCOPES = [
  'mikefluff:purchase',
  'mikefluff:booking',
  'mikefluff:discuss',
  'mikefluff:author',
] as const;

/**
 * The Press's other book sites, on the shared reader (@inite/reader):
 * `…:discuss` comments in a chapter's discussion or emails the author a note
 * in the signed-in reader's name; `…:author` opens the author's inbox (the
 * site also checks the account is the author's). Enforced by each site's MCP door
 * (https://neuralcosmology.com/mcp/account, https://nobody-quits.com/mcp).
 */
export const NEURALCOSMOLOGY_SCOPES = [
  'neuralcosmology:discuss',
  'neuralcosmology:author',
] as const;
export const NOBODYQUITS_SCOPES = ['nobodyquits:discuss', 'nobodyquits:author'] as const;

/**
 * Break3's MCP server (resource `https://break3.app/mcp`). `break3:read`
 * lets an assistant see the person's habits, check-ins and progress;
 * `break3:write` lets it check in, start a habit and ask the coach for them.
 * A person can give an assistant read-only access. Enforced by Break3's MCP door.
 */
export const BREAK3_SCOPES = ['break3:read', 'break3:write'] as const;

/**
 * The person's INITE wallet (billing, resource `https://billing.inite.ai/mcp/wallet`).
 * `wallet:pay` lets an agent pay from it: on the way in it becomes an
 * `inite_wallet` authorization detail with the default limits, so the person
 * sees the limits on the consent screen and approves with a passkey
 * (wallet-grant.ts). MCP clients ask for scopes, not authorization_details.
 */
export const WALLET_SCOPES = ['wallet:pay'] as const;

/**
 * The person's INITE billing account (resource `https://billing.inite.ai/mcp`).
 * `billing:account` lets a client read what the person has bought — orders,
 * subscriptions, entitlements, credit balance — and start a checkout whose
 * payment the person completes themselves on the hosted page. It moves no
 * money: paying from a balance is `wallet:pay`, with its own limits and
 * passkey. Enforced by billing's MCP endpoint.
 */
export const BILLING_SCOPES = ['billing:account'] as const;

/**
 * inite.fund (strateg, resource `https://app.inite.fund/mcp`). Every caller
 * of the fund's MCP needs `fund:read` (viewer); `fund:write` lets it act as
 * an operator at most, never admin. Enforced by the fund's resource server.
 */
export const FUND_SCOPES = ['fund:read', 'fund:write'] as const;

/**
 * The company products' tenant doors (`https://<product site>/mcp/{companySlug}`),
 * from inite-shared's family door registry (packages/mcp/src/registry/doors.ts,
 * owner decision 9, 09.11.2026): `<product>:read` for the read-only tools,
 * `<product>:write` for the rest. Since @inite/mcp's tenant door of 09.11.2026
 * (owner decision 1) a token that names neither is 403, so a door that moves
 * to it needs its scopes here first: inite.services was the first (14.11.2026).
 * The product key is the registry's: `sport` is inite.training. Purchase
 * scopes are not here yet: no door enforces one.
 */
export const TENANT_PRODUCTS = [
  'rent',
  'shop',
  'food',
  'sport',
  'travel',
  'events',
  'services',
  'estate',
  'health',
  'digital',
  'bloom',
  'education',
] as const;
export const TENANT_SCOPES: readonly string[] = TENANT_PRODUCTS.flatMap((p) => [
  `${p}:read`,
  `${p}:write`,
]);

/**
 * Identity scopes only a first-party family product may hold. `telegram` adds
 * the `telegram_id` claim (telegram-claim.ts): the person's Telegram id is the
 * same in every product, so a third-party client must never see it. Never in
 * {@link DCR_VERTICAL_SCOPES}; {@link permittedScopes} drops it for any client
 * that is not first-party, whatever its allow-list says (issue #299).
 */
export const FIRST_PARTY_SCOPES = ['telegram'] as const;

/**
 * Machine scope of a customer-lane client that keeps its own storefront orgs
 * (PUT /v1/customer-lane/orgs/:slug, issue #304). Granted only through a
 * manifest's customerLanePrefix (src/clients/manifest.ts), never to a
 * dynamically registered client (it is not in DCR_VERTICAL_SCOPES).
 */
export const CUSTOMER_LANE_SCOPES = ['customer-lane:orgs'] as const;

/**
 * The granular scopes of a machine operator of this server
 * (src/admin/machine-operator.ts): one per area of the admin API, read-only.
 * Held only by a first-party client_credentials client that carries the
 * `machineOperator` mark; never by a self-registered client (not in
 * {@link DCR_VERTICAL_SCOPES}).
 */
export const ADMIN_MACHINE_SCOPES = [
  'admin:stats:read',
  'admin:users:read',
  'admin:clients:read',
  'admin:audit:read',
  'admin:settings:read',
] as const;

/**
 * Machine scope of the monitoring scraper: opens `GET /metrics`
 * (common/metrics-scrape.guard.ts) and nothing else. Held only by a
 * first-party client_credentials client that carries the `machineOperator`
 * mark (oauth/operator-client.ts); not in {@link supportedScopes}, so it is
 * not advertised and an org API key cannot be minted with it.
 */
export const METRICS_SCOPE = 'metrics:read';

/**
 * Machine scope of a product backend that puts the partner roles on a
 * person's account (POST /v1/service/users/partner-role,
 * src/service-roles/partner-role.ts): `partner` and `partner:<code>`, never
 * any other role. Operator-provisioned through a manifest's `scopes`; never
 * to a dynamically registered client (not in DCR_VERTICAL_SCOPES), and not
 * in {@link supportedScopes}, so an org API key cannot be minted with it.
 */
export const SERVICE_ROLE_SCOPES = ['roles:partner'] as const;

/**
 * Machine scope of a product that keeps its tenants' teams in INITE ID
 * (/v1/app-orgs, issue #350): its own orgs, members, custom roles and
 * invites. Granted only through a manifest's orgsPrefix
 * (src/clients/manifest.ts); never to a dynamically registered client (not
 * in DCR_VERTICAL_SCOPES), and not in {@link supportedScopes}, so an org API
 * key cannot be minted with it.
 */
export const APP_ORGS_SCOPES = ['orgs:manage'] as const;

/**
 * Vertical scopes an anonymous RFC 7591 registration may request. The
 * sensitive tail of BRAIN_SCOPES (admin / PII / registry publishing) stays
 * operator-provisioned: a self-registered MCP client can ask a user for
 * read/write memory access, never for tenant administration.
 */
export const DCR_VERTICAL_SCOPES = [
  'brain:read',
  'brain:write',
  ...MIKEFLUFF_SCOPES,
  ...NEURALCOSMOLOGY_SCOPES,
  ...NOBODYQUITS_SCOPES,
  ...WALLET_SCOPES,
  ...BILLING_SCOPES,
  ...FUND_SCOPES,
  ...BREAK3_SCOPES,
  ...TENANT_SCOPES,
];

/** Everything the AS can put in a token — discovery `scopes_supported`. */
export function supportedScopes(): string[] {
  return [
    ...STANDARD_SCOPES,
    ...BRAIN_SCOPES,
    ...MIKEFLUFF_SCOPES,
    ...NEURALCOSMOLOGY_SCOPES,
    ...NOBODYQUITS_SCOPES,
    ...WALLET_SCOPES,
    ...BILLING_SCOPES,
    ...FUND_SCOPES,
    ...BREAK3_SCOPES,
    ...TENANT_SCOPES,
    ...FIRST_PARTY_SCOPES,
    ...CUSTOMER_LANE_SCOPES,
    ...ADMIN_MACHINE_SCOPES,
  ];
}

/** The subset RFC 7591 dynamic registration may grant to a new client. */
export function dcrSupportedScopes(): string[] {
  return [...STANDARD_SCOPES, ...DCR_VERTICAL_SCOPES];
}

/** The scope granted when a request names none. */
export const DEFAULT_SCOPE = 'openid profile email';

/** RFC 7591 clients get a `dcr_` client_id (OAuthClientRegistryService). */
export function isDynamicClientId(clientId: string | null | undefined): boolean {
  return typeof clientId === 'string' && clientId.startsWith('dcr_');
}

/**
 * A client nobody provisioned: RFC 7591 registration (`dcr_*`) or a Client ID
 * Metadata Document (an https URL as client_id). Whatever its row says, it is
 * never first-party and never holds more than open registration may.
 */
export function isSelfRegisteredClientId(clientId: string | null | undefined): boolean {
  return isDynamicClientId(clientId) || isMetadataDocumentClientId(clientId);
}

/** What {@link grantableScope} needs to know about the client. */
export interface ScopeBoundClient {
  clientId: string;
  allowedScopes?: readonly string[] | null;
  isPublic?: boolean | null;
  /** Without it (a caller that selected less) {@link FIRST_PARTY_SCOPES} are dropped. */
  firstParty?: boolean | null;
}

/**
 * The requested scopes this client may hold, without any default.
 *
 * - A self-registered client (`dcr_*`, or a metadata document) is held to the
 *   open-registration set
 *   ({@link dcrSupportedScopes}). Its registered `scope` stays informational
 *   on purpose: an MCP client registers first and learns the scopes it needs
 *   from the resource server afterwards.
 * - Every other client is held to its own `allowedScopes`, plus the OIDC
 *   baseline ({@link STANDARD_SCOPES}), which names the person and carries
 *   no privilege at a resource server. A first-party client skips the consent
 *   screen, so before this rule a product client (or anyone holding its
 *   secret) could ask for `brain:admin` or `fund:write` and get it silently.
 * - A public client (no secret, e.g. `inite-cli`) may also ask for what an
 *   open registration could ({@link DCR_VERTICAL_SCOPES}): it is an agent's
 *   door to the family MCPs, the same as a self-registered one, and is held
 *   to no more than one either.
 *
 * Anything else is dropped (RFC 6749 §3.3 lets the server grant less than
 * was asked; the token response's `scope` says what was granted).
 */
export function permittedScopes(
  client: ScopeBoundClient | string | null | undefined,
  requested: string | null | undefined,
): string[] {
  const scopes = [...new Set((requested ?? '').split(/\s+/).filter(Boolean))];
  const clientId = typeof client === 'string' ? client : client?.clientId;
  if (isSelfRegisteredClientId(clientId)) {
    const allowed = new Set(dcrSupportedScopes());
    return scopes.filter((s) => allowed.has(s));
  }
  if (!client || typeof client === 'string') {
    // No row to check against: the OIDC baseline only.
    const std = new Set<string>(STANDARD_SCOPES);
    return scopes.filter((s) => std.has(s));
  }
  const allowed = new Set<string>([
    ...STANDARD_SCOPES,
    ...(client.allowedScopes ?? []),
    ...(client.isPublic === true ? DCR_VERTICAL_SCOPES : []),
  ]);
  if (client.firstParty !== true) {
    for (const s of FIRST_PARTY_SCOPES) allowed.delete(s);
  }
  return scopes.filter((s) => allowed.has(s));
}

/**
 * What an authorization_code request may actually be granted: the
 * {@link permittedScopes}, or {@link DEFAULT_SCOPE} when nothing is left, as
 * an empty request always has.
 */
export function grantableScope(
  client: ScopeBoundClient | string | null | undefined,
  requested: string | null | undefined,
): string {
  const scopes = permittedScopes(client, requested);
  return scopes.length > 0 ? scopes.join(' ') : DEFAULT_SCOPE;
}
