import { DEFAULT_SCOPES_WITHOUT_ORGANISATION } from '../../oauth/scope-entitlement';
import type { SettingDef } from './settings.registry';

/**
 * The OAuth clients whose sign-in provisions a workspace by default: the
 * family products that sell a plan to an organisation (billing subscriber
 * `org:<org_id>`, owner decision 31.10.2026). Their sign-in asks for plain
 * OIDC scopes, so the brain-scope test (oauth/personal-workspace.ts) never
 * fires for them, and a brand-new customer would reach checkout with no org
 * and be refused.
 * Operators override the list with PERSONAL_WORKSPACE_CLIENTS.
 */
export const DEFAULT_PERSONAL_WORKSPACE_CLIENTS =
  'inite-rent,inite-education,inite-ai,ideaudit-dashboard';

/**
 * The Tokens settings about the organisation a person's token names: the
 * personal workspace (oauth/personal-workspace.service.ts) and the product
 * scopes that need one (oauth/scope-entitlement.ts).
 */
export const ORGANISATION_SETTINGS: readonly SettingDef[] = [
  {
    key: 'PUBLIC_CLIENT_CONSENT_REQUIRED',
    type: 'flag',
    group: 'Tokens',
    label: 'Public clients always ask for product scopes',
    description:
      'An own (first-party) application skips the consent screen only when it is confidential. A public ' +
      'client (no secret: a CLI, a native or browser app) cannot prove it is itself, so a request through ' +
      'it for anything beyond openid, profile, email and offline_access shows the consent screen, and the ' +
      'approval is remembered per person and client. Off = every first-party client skips the screen.',
    default: 'true',
  },
  {
    key: 'PERSONAL_WORKSPACE_PROVISIONING_ENABLED',
    type: 'flag',
    group: 'Tokens',
    label: 'Personal workspace on first use',
    description:
      'Give a user with no organisation one (owner membership) the first time ' +
      "they request a provisioning vertical's scopes — so an OAuth flow from " +
      'an MCP client ends in a usable tenant instead of a token with no org claim. ' +
      'While product scopes need an organisation, a request for any product scope counts. ' +
      'Off = unchanged behaviour: no membership, no org.',
  },
  {
    key: 'PERSONAL_WORKSPACE_REQUIRES_VERIFIED_EMAIL',
    type: 'flag',
    group: 'Tokens',
    label: 'Personal workspace needs a verified e-mail',
    description:
      'A personal workspace is created only for an account with a verified e-mail address. ' +
      'An account without one (wallet or Telegram sign-in, an unverified sign-up) gets a token ' +
      'with no organisation until it adds and verifies an address. Off = any account gets one.',
    default: 'true',
  },
  {
    key: 'APP_ORG_MEMBER_NEEDS_ACCEPTANCE',
    type: 'flag',
    group: 'Tokens',
    label: 'A direct add to an app organisation waits for the person',
    description:
      'On = a product that adds a person to one of its organisations by DID (PUT /v1/app-orgs/:slug/members/:sub) ' +
      'writes the membership as pending until that person accepts (POST .../members/:sub/accept); the first ' +
      'member of an empty organisation is active at once. A pending membership gives no right and is in no ' +
      'token. Turn it on only when every product that adds members this way calls the accept route. ' +
      'Off = the person is an active member as soon as they are added.',
    default: 'false',
  },
  {
    key: 'PRODUCT_SCOPES_REQUIRE_ORGANISATION',
    type: 'flag',
    group: 'Tokens',
    label: 'Product scopes need an organisation',
    description:
      "A person's token carries a product scope (brain:*, fund:*, a product's read/write) only when it " +
      'names an organisation: an active membership, a personal workspace included. Without one the ' +
      'scope is left out and the sign-in still completes. Identity, wallet and billing-account scopes ' +
      '(the list below) are not affected, nor are machine tokens. Applies while RBAC token claims are on. ' +
      'Off = a scope depends on the client alone.',
    default: 'true',
  },
  {
    key: 'SCOPES_WITHOUT_ORGANISATION',
    type: 'csv',
    group: 'Tokens',
    label: 'Scopes that need no organisation',
    description:
      'The scopes a person without an organisation may still be granted while the rule above is on: ' +
      "the ones that name the person or open the person's own wallet and billing account.",
    default: DEFAULT_SCOPES_WITHOUT_ORGANISATION,
  },
  {
    key: 'PERSONAL_WORKSPACE_CLIENTS',
    type: 'csv',
    group: 'Tokens',
    label: 'Clients that provision a workspace',
    description:
      'OAuth client ids whose sign-in gives a user with no organisation a personal ' +
      'workspace (owner), alongside brain scopes: the products whose plan is bought by ' +
      'an organisation. Only applies while PERSONAL_WORKSPACE_PROVISIONING_ENABLED is on.',
    default: DEFAULT_PERSONAL_WORKSPACE_CLIENTS,
  },
];
