import type { SettingDef } from './settings.registry';

/** Mutual-TLS client authentication (RFC 8705): where the certificate comes from
 * and which ones are trusted. The switch is MTLS_ENABLED. */
export const MTLS_SETTINGS: readonly SettingDef[] = [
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
];
