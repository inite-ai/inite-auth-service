/**
 * The registry of operator-tunable runtime settings. This is the single source
 * of truth for which env keys may be overridden from the admin UI, how each is
 * typed/validated, and how it's grouped/labelled for display. A key NOT in this
 * list can never be written through the settings API (secrets like JWT/SMTP keys
 * are intentionally absent — they stay env-only).
 */

import { DEFAULT_PERSONAL_WORKSPACE_CLIENTS } from '../../oauth/personal-workspace';
import { durationSeconds } from '../../oauth/token-expiry';

export type SettingType = 'flag' | 'duration' | 'csv' | 'text';

export interface SettingDef {
  key: string;
  type: SettingType;
  group: string;
  label: string;
  description: string;
  /** Fallback used when neither a DB override nor an env value is present. */
  default?: string;
  /** Large/sensitive value — the API returns whether it's set, not the value. */
  secret?: boolean;
  /** `duration` only: the longest value an operator may set, in seconds. */
  maxSeconds?: number;
}

export const SETTINGS_REGISTRY: readonly SettingDef[] = [
  // --- Security features (RFC gates) ---
  {
    key: 'RAR_ENABLED',
    type: 'flag',
    group: 'Security features',
    label: 'Rich Authorization Requests',
    description: 'RFC 9396 — accept typed `authorization_details` at /authorize + /par.',
  },
  {
    key: 'TON_WALLET_LINKING_ENABLED',
    type: 'flag',
    group: 'Security features',
    label: 'TON wallet linking',
    description:
      'Accept TON Connect ton_proof at /wallet/ton/link. Off until the proof has been exercised against live wallets across TON wallet versions.',
  },
  {
    key: 'EVM_SIGNATURE_RPC_URL',
    type: 'text',
    group: 'Wallets',
    label: 'RPC for contract-wallet signatures',
    description:
      'A wallet that is a contract (Coinbase Smart Wallet, Safe) has no key to recover a signature from: ' +
      'the contract is asked on the one chain this RPC serves (EIP-1271, ERC-6492), read-only. ' +
      'For example https://mainnet.base.org. Not set = only ordinary keys can sign in or be linked.',
  },
  {
    key: 'WALLETCONNECT_PROJECT_ID',
    type: 'text',
    group: 'Wallets',
    label: 'WalletConnect project id',
    description:
      'The project id from Reown (WalletConnect) for linking a mobile wallet by QR code. ' +
      'It is public: the browser reads it. Not set = WalletConnect is not offered.',
  },
  {
    key: 'MTLS_ENABLED',
    type: 'flag',
    group: 'Security features',
    label: 'mTLS + certificate-bound tokens',
    description: 'RFC 8705 — mutual-TLS client auth and cnf["x5t#S256"] token binding.',
  },
  {
    key: 'SCIM_ENABLED',
    type: 'flag',
    group: 'Security features',
    label: 'SCIM 2.0 provisioning',
    description: 'RFC 7643/7644 — inbound user/group sync at /scim/v2.',
  },
  {
    key: 'SAML_ENABLED',
    type: 'flag',
    group: 'Security features',
    label: 'SAML 2.0 SSO',
    description: 'Inbound enterprise SSO at /v1/auth/saml (Service Provider).',
  },
  {
    key: 'TELEGRAM_PROVIDER_ENABLED',
    type: 'flag',
    group: 'Security features',
    label: 'Telegram sign-in',
    description:
      'Accept Telegram Login Widget and Mini App initData sign-ins at /v1/auth/telegram, ' +
      'verified with the bots in TELEGRAM_BOTS (tokens env-only). Off = the surface 404s.',
  },
  {
    key: 'TELEGRAM_AUTH_MAX_AGE',
    type: 'duration',
    group: 'Security features',
    label: 'Telegram payload max age',
    description: 'Oldest auth_date a Telegram widget payload or initData is accepted with (e.g. 1h, 1d).',
    default: '1d',
  },
  // --- Sign-up protection ---
  {
    key: 'SIGNUP_BLOCKED_EMAIL_DOMAINS',
    type: 'csv',
    group: 'Sign-up protection',
    label: 'Extra blocked e-mail domains',
    description:
      'Domains no new account may be created on, in addition to the bundled list of ' +
      'disposable-mail providers (src/common/signup/disposable-email-domains.ts). ' +
      'Subdomains match. Accounts that already exist keep signing in.',
  },
  {
    key: 'SIGNUP_ALLOWED_EMAIL_DOMAINS',
    type: 'csv',
    group: 'Sign-up protection',
    label: 'Allowed e-mail domains (exceptions)',
    description:
      'Domains exempt from the disposable-mail block: an entry here wins over the bundled ' +
      'list and over the extra blocked domains. Subdomains match.',
  },
  {
    key: 'SIGNUP_SUBNET_LIMIT',
    type: 'text',
    group: 'Sign-up protection',
    label: 'New accounts per network',
    description:
      'How many accounts may be created from one network (IPv4 /24, IPv6 /64) inside ' +
      'SIGNUP_SUBNET_WINDOW, by password, e-mail code or sign-in link together. ' +
      'A whole number; 0 turns the limit off.',
    default: '10',
  },
  {
    key: 'SIGNUP_SUBNET_WINDOW',
    type: 'duration',
    group: 'Sign-up protection',
    label: 'New accounts per network: window',
    description: 'The window SIGNUP_SUBNET_LIMIT counts in (e.g. 1h).',
    default: '1h',
    maxSeconds: 86400,
  },
  {
    key: 'LOGIN_SUBNET_LIMIT',
    type: 'text',
    group: 'Sign-up protection',
    label: 'Password sign-in attempts per network',
    description:
      'How many password sign-in attempts one network (IPv4 /24, IPv6 /64) may make inside ' +
      'LOGIN_SUBNET_WINDOW, on top of the per-address and per-account limits. ' +
      'A whole number; 0 turns the limit off.',
    default: '100',
  },
  {
    key: 'LOGIN_SUBNET_WINDOW',
    type: 'duration',
    group: 'Sign-up protection',
    label: 'Password sign-in attempts per network: window',
    description: 'The window LOGIN_SUBNET_LIMIT counts in (e.g. 10m).',
    default: '10m',
    maxSeconds: 86400,
  },
  // --- Tokens ---
  {
    key: 'RBAC_TOKEN_CLAIMS_ENABLED',
    type: 'flag',
    group: 'Tokens',
    label: 'RBAC token claims',
    description: 'Embed organization + role claims in issued access tokens.',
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
      'Off = unchanged behaviour: no membership, no org.',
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
  {
    key: 'CUSTOMER_LANE_ENABLED',
    type: 'flag',
    group: 'Tokens',
    label: 'Customer lane (storefront sign-in)',
    description:
      "A tenant's own customers sign in through auth: a client marked customerLane " +
      'that sends organization=<slug> gets a passwordless (email code or link) person ' +
      'a `customer` membership in that org, and a token for it (org_role=customer). ' +
      'Off = the organization parameter is ignored and no customer is ever created.',
  },
  {
    key: 'DEMO_GRANT_ENABLED',
    type: 'flag',
    group: 'Tokens',
    label: 'Demo sign-in grant',
    description:
      'Let a first-party confidential client exchange `demo:<persona>` ' +
      '(RFC 8693, subject_token_type urn:inite:params:oauth:token-type:demo-persona) ' +
      'for a read-only 2 h token of that persona in the «Atlântica Group (demo)» org. ' +
      'No refresh token. On by default (owner, 19.11.2026); "false" turns it off, and ' +
      'then every demo request is refused with invalid_grant.',
    default: 'true',
  },
  {
    key: 'JWT_ACCESS_TOKEN_EXPIRY',
    type: 'duration',
    group: 'Tokens',
    label: 'User access-token TTL',
    description: 'Lifetime of user-flow access tokens (e.g. 10m, 1h).',
    default: '10m',
  },
  {
    key: 'REFRESH_REUSE_GRACE',
    type: 'duration',
    group: 'Tokens',
    label: 'Refresh-token reuse grace',
    description:
      'RFC 9700 §4.14.2 — how long after a rotation the same client may present the ' +
      'rotated refresh token again (processes sharing one sign-in refreshing at once) and ' +
      'get back the same pair the rotation returned, while that pair is live. Later, or once ' +
      'the family is revoked, a replay revokes the family as theft. Needs ' +
      'FIELD_ENCRYPTION_KEY (the pair is kept encrypted for the window). 0 = off, at most 60s.',
    default: '30s',
    maxSeconds: 60,
  },
  {
    key: 'JWT_M2M_ACCESS_TOKEN_EXPIRY',
    type: 'duration',
    group: 'Tokens',
    label: 'M2M access-token TTL',
    description: 'Lifetime of client_credentials / exchange tokens (e.g. 5m).',
    default: '5m',
  },
  // --- RAR ---
  {
    key: 'AUTHORIZATION_DETAILS_TYPES',
    type: 'csv',
    group: 'Rich Authorization Requests',
    label: 'Accepted authorization_details types',
    description: 'Comma-separated allow-list advertised in discovery + enforced.',
    default: 'inite_mcp_resource,payment_initiation,inite_wallet',
  },
  // --- mTLS ---
  {
    key: 'MTLS_CLIENT_CERT_HEADER',
    type: 'text',
    group: 'mTLS',
    label: 'Forwarded client-cert header',
    description: 'Proxy header carrying the client certificate.',
    default: 'x-forwarded-tls-client-cert',
  },
  {
    key: 'MTLS_ISSUER',
    type: 'text',
    group: 'mTLS',
    label: 'mTLS host (endpoint aliases)',
    description: 'Separate mTLS host advertised as mtls_endpoint_aliases.',
  },
  {
    key: 'MTLS_TRUSTED_CA_CERT',
    type: 'text',
    group: 'mTLS',
    label: 'Trusted client CA (PEM)',
    description: 'PEM CA that tls_client_auth (PKI) client certs must chain to.',
    secret: true,
  },
  {
    key: 'MTLS_REVOKED_CERTS',
    type: 'csv',
    group: 'mTLS',
    label: 'Revoked client certificates',
    description:
      'Deny-list checked on every mTLS client authentication (the edge has no CRL): ' +
      'x5t#S256 thumbprints, hex SHA-256 fingerprints or hex serial numbers.',
  },
] as const;

const BY_KEY = new Map(SETTINGS_REGISTRY.map((s) => [s.key, s]));

/** The registry entry for a key, or undefined if the key isn't operator-tunable. */
export function settingDef(key: string): SettingDef | undefined {
  return BY_KEY.get(key);
}

function validateDuration(def: SettingDef, value: string): string | null {
  const seconds = durationSeconds(value);
  if (seconds === null) return 'must be a duration like 10m, 1h, 3600s';
  if (def.maxSeconds !== undefined && seconds > def.maxSeconds) {
    return `must be at most ${def.maxSeconds}s`;
  }
  return null;
}

/** Validate a raw string value against a setting's type. Returns an error or null. */
export function validateSettingValue(def: SettingDef, value: string): string | null {
  switch (def.type) {
    case 'flag':
      return value === 'true' || value === 'false' ? null : 'must be "true" or "false"';
    case 'duration':
      return validateDuration(def, value);
    case 'csv':
      return value
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean).length > 0
        ? null
        : 'must be a non-empty comma-separated list';
    case 'text':
      return value.length > 0 ? null : 'must not be empty';
    default:
      return 'unknown setting type';
  }
}
