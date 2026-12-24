import type { SettingDef } from './settings.registry';

/** Runtime settings of sender-constrained tokens (RFC 9449, DPoP). See SECURITY.md. */
export const DPOP_SETTINGS: readonly SettingDef[] = [
  {
    key: 'DPOP_ENABLED',
    type: 'flag',
    group: 'Security features',
    label: 'DPoP sender-constrained tokens',
    description:
      'RFC 9449 — a `DPoP` proof offered at the token endpoint binds the access token (`cnf.jkt`) ' +
      'and, for a public client, its refresh tokens to the client’s key. Off = proofs are not ' +
      'honoured for new tokens; tokens already bound keep needing their key.',
    default: 'true',
  },
  {
    key: 'DPOP_REQUIRED_FOR_PUBLIC_CLIENTS',
    type: 'flag',
    group: 'Security features',
    label: 'Require DPoP from public clients',
    description:
      'A public client (CLI, MCP client, self-registered or metadata-document client) gets tokens ' +
      'only with a DPoP proof. Turn on after every such client and every resource server it calls ' +
      'supports DPoP: a client that sends none is refused with invalid_dpop_proof. ' +
      'Has no effect while DPoP is off.',
    default: 'false',
  },
];
