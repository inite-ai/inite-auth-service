/**
 * WebAuthn answers as a browser serialises them (PublicKeyCredential.toJSON(),
 * @simplewebauthn/browser), with the members a current browser adds beyond
 * what the server reads. The values are encodings of dummy bytes: they have
 * the right shape and verify nothing.
 */
const b64u = (text: string): string => Buffer.from(text).toString('base64url');

const CREDENTIAL_ID = b64u('credential-id-of-sixteen+bytes');

export const browserRegistration = (): Record<string, unknown> => ({
  id: CREDENTIAL_ID,
  rawId: CREDENTIAL_ID,
  type: 'public-key',
  authenticatorAttachment: 'platform',
  clientExtensionResults: { credProps: { rk: true } },
  response: {
    clientDataJSON: b64u(
      JSON.stringify({
        type: 'webauthn.create',
        challenge: b64u('challenge'),
        origin: 'https://login.example.com',
        crossOrigin: false,
      }),
    ),
    attestationObject: b64u('attestation-object'.repeat(20)),
    transports: ['internal', 'hybrid'],
    // Beyond what the server reads: Level 3 members a browser also sends.
    authenticatorData: b64u('authenticator-data'.repeat(8)),
    publicKeyAlgorithm: -7,
    publicKey: b64u('subject-public-key-info'.repeat(4)),
  },
});

export const browserAuthentication = (): Record<string, unknown> => ({
  id: CREDENTIAL_ID,
  rawId: CREDENTIAL_ID,
  type: 'public-key',
  authenticatorAttachment: 'cross-platform',
  clientExtensionResults: {},
  response: {
    clientDataJSON: b64u(
      JSON.stringify({
        type: 'webauthn.get',
        challenge: b64u('challenge'),
        origin: 'https://login.example.com',
        crossOrigin: false,
        other_keys_can_be_added_here: 'do not compare clientDataJSON against a template',
      }),
    ),
    authenticatorData: b64u('authenticator-data'.repeat(2)),
    signature: b64u('signature'.repeat(8)),
    userHandle: b64u('user-handle'),
  },
  // A member no version of the standard names yet.
  somethingNew: { nested: [1, 2, 3] },
});

/** The request bodies of the verify endpoints. */
export const registrationBody = () => ({ response: browserRegistration() });
export const authenticationBody = () => ({ response: browserAuthentication() });
