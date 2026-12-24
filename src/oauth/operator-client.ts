import { ADMIN_MACHINE_SCOPES, METRICS_SCOPE, isSelfRegisteredClientId } from './oauth-scopes.registry';

/**
 * Which clients may carry operator power over THIS server. Two
 * explicit marks on the client row, both off by default, neither ever
 * honoured for a self-registered (`dcr_*`) client:
 *
 *  - `machineOperator`: a first-party client_credentials client may hold the
 *    scopes below: the granular admin scopes (admin/machine-operator.ts),
 *    SCIM provisioning and the metrics scrape. Product scopes (Brain, Billing, customer lane, app
 *    orgs, partner roles) are not touched by this mark and stay exactly as
 *    the client's `allowedScopes` say.
 *  - `operatorClaims`: a token issued to this client for an operator's
 *    account may state the operator's power (`platform_role`, the platform
 *    role words, the `admin` scope). Without it an operator who connects an
 *    assistant, a CLI or an MCP client gives it their person, not their
 *    power. A client that holds the device grant never carries it: a device
 *    is approved on another screen, by whoever follows a link.
 *
 * The catch-all `admin` scope belongs to a person's token alone: it is never
 * issued on client_credentials, marked or not.
 */
export const MACHINE_OPERATOR_SCOPES: readonly string[] = [
  ...ADMIN_MACHINE_SCOPES,
  'scim:read',
  'scim:write',
  METRICS_SCOPE,
];
const PERSON_ONLY_SCOPE = 'admin';

const CLIENT_CREDENTIALS = 'client_credentials';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

interface OperatorClientRow {
  clientId: string;
  machineOperator?: boolean | null;
  operatorClaims?: boolean | null;
  allowedGrants?: string[] | null;
  allowedScopes?: string[] | null;
  isPublic?: boolean | null;
  firstParty?: boolean | null;
}

export function mayHoldOperatorScopes(client: OperatorClientRow): boolean {
  return (
    client.machineOperator === true &&
    client.firstParty === true &&
    !isSelfRegisteredClientId(client.clientId)
  );
}

export function carriesOperatorClaims(client: OperatorClientRow | null | undefined): boolean {
  if (!client || client.operatorClaims !== true || isSelfRegisteredClientId(client.clientId)) return false;
  return !(client.allowedGrants ?? []).includes(DEVICE_GRANT);
}

/**
 * What a self-registered client may hold with no person behind it: its own
 * wallet and billing account, nothing of a tenant's, of Brain's or of this
 * server's. Everything else it registered for needs a person to approve it
 * (authorization_code, device flow).
 */
export const SELF_AGENT_MACHINE_SCOPES: readonly string[] = [
  'openid',
  'wallet:pay',
  'billing:account',
];

/** The scopes a client_credentials token of this client may carry. */
export function machineGrantableScopes(client: OperatorClientRow): string[] {
  const allowed = client.allowedScopes ?? [];
  if (isSelfRegisteredClientId(client.clientId)) {
    return allowed.filter((s) => SELF_AGENT_MACHINE_SCOPES.includes(s));
  }
  const own = allowed.filter((s) => s !== PERSON_ONLY_SCOPE);
  if (mayHoldOperatorScopes(client)) return own;
  return own.filter((s) => !MACHINE_OPERATOR_SCOPES.includes(s));
}

/** What is wrong with the marks themselves, whatever the scopes. */
function markProblem(row: OperatorClientRow, grants: string[]): string | null {
  const marked = row.machineOperator === true || row.operatorClaims === true;
  if (marked && isSelfRegisteredClientId(row.clientId)) {
    return 'A self-registered client cannot be marked for operator power';
  }
  if (row.operatorClaims === true && (grants.includes(DEVICE_GRANT) || row.isPublic === true)) {
    return 'operatorClaims needs a confidential client without the device grant';
  }
  if (row.machineOperator === true && row.firstParty !== true) {
    return 'machineOperator needs a first-party client';
  }
  return null;
}

/** What a client_credentials client may not hold. */
function machineScopeProblem(row: OperatorClientRow): string | null {
  const scopes = row.allowedScopes ?? [];
  // `admin` on a user-flow client is bounded per person (admin-scopes.ts);
  // on client_credentials there is no person: never.
  if (scopes.includes(PERSON_ONLY_SCOPE)) {
    return 'client_credentials cannot hold the admin scope; use the granular admin:* scopes';
  }
  const held = scopes.filter((s) => MACHINE_OPERATOR_SCOPES.includes(s));
  if (held.length > 0 && row.machineOperator !== true) {
    return `client_credentials with ${held.join(', ')} needs machineOperator`;
  }
  return null;
}

/**
 * Why a client row may not be written as asked, or null. The row is the one
 * that would exist after the write.
 */
export function operatorClientProblem(row: OperatorClientRow): string | null {
  const grants = row.allowedGrants ?? [];
  const mark = markProblem(row, grants);
  if (mark) return mark;
  return grants.includes(CLIENT_CREDENTIALS) ? machineScopeProblem(row) : null;
}
