import type { SettingDef } from './settings.registry';

/** Whether a token names an organisation and a role. */
export const TOKEN_CLAIM_SETTINGS: readonly SettingDef[] = [
  {
    key: 'RBAC_TOKEN_CLAIMS_ENABLED',
    type: 'flag',
    group: 'Tokens',
    label: 'RBAC token claims',
    description: 'Embed organization + role claims in issued access tokens.',
  },
];

/** The lanes a token can come through besides an ordinary sign-in. */
export const TOKEN_LANE_SETTINGS: readonly SettingDef[] = [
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
      'The personas are owner, manager and staff, or the ones the client declares (demoPersonas in its manifest). ' +
      'No refresh token. On by default (owner, 19.11.2026); "false" turns it off, and ' +
      'then every demo request is refused with invalid_grant.',
    default: 'true',
  },
];

/** How long a person's access token lives, and the refresh-token reuse window. */
export const TOKEN_LIFETIME_SETTINGS: readonly SettingDef[] = [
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
];

/** How long a machine token lives. */
export const M2M_TOKEN_SETTINGS: readonly SettingDef[] = [
  {
    key: 'JWT_M2M_ACCESS_TOKEN_EXPIRY',
    type: 'duration',
    group: 'Tokens',
    label: 'M2M access-token TTL',
    description: 'Lifetime of client_credentials / exchange tokens (e.g. 5m).',
    default: '5m',
  },
];
