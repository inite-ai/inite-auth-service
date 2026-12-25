/** The fields of an OAuth client whose change is a change of what the client may do. */
const SECURITY_FIELDS = [
  'redirectUris',
  'allowedScopes',
  'allowedGrants',
  'allowedAudiences',
  'active',
  'companyId',
  'firstParty',
  'machineOperator',
  'operatorClaims',
  'tokenEndpointAuthMethod',
  'backchannelLogoutUri',
  'jwksUri',
] as const;

const shown = (value: unknown): string =>
  Array.isArray(value) ? [...value].map(String).sort().join(' ') : String(value ?? '');

/**
 * What an operator's edit changed among the security-relevant fields of a
 * client, as `field=value` before and after, for its `client.updated`
 * event. A field that was sent with the value it already had is left out.
 * No secret is among these fields.
 */
export function clientChange(
  before: unknown,
  body: Record<string, unknown>,
): { old: string[]; new: string[] } {
  const was = (before ?? {}) as Record<string, unknown>;
  const changed = SECURITY_FIELDS.filter(
    (field) => body[field] !== undefined && shown(body[field]) !== shown(was[field]),
  );
  return {
    old: changed.map((field) => `${field}=${shown(was[field])}`),
    new: changed.map((field) => `${field}=${shown(body[field])}`),
  };
}
