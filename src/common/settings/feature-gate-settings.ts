import type { SettingDef } from './settings.registry';

/** The protocol and sign-in features an operator switches on or off, with the
 * wallet and Telegram values that go with them. */
export const FEATURE_GATE_SETTINGS: readonly SettingDef[] = [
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
    description:
      'Oldest auth_date a Telegram widget payload or initData is accepted with (e.g. 1h, 1d).',
    default: '1d',
  },
];
