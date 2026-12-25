import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/types';
import { passkeyMalformed } from './passkey-errors';

/**
 * The shape of a WebAuthn answer, checked before it is handed to the passkey
 * service and the WebAuthn library as a typed value.
 *
 * Only the members the library reads are checked (WebAuthn Level 3,
 * RegistrationResponseJSON and AuthenticationResponseJSON). Anything else a
 * browser or an authenticator adds (`publicKey`, `publicKeyAlgorithm`,
 * `authenticatorData` beside an attestation, members that do not exist yet)
 * is left alone, and the object is returned as it arrived: nothing is copied,
 * stripped or defaulted, so a well-formed answer reaches the library exactly
 * as the client sent it.
 *
 * The caps are far above what a real ceremony produces. They bound what the
 * decoders are given, not what an authenticator may do.
 */
const MAX_CREDENTIAL_ID = 1366; // 1023 bytes, the longest credential id WebAuthn allows
const MAX_CLIENT_DATA = 16_384;
const MAX_AUTHENTICATOR_DATA = 16_384;
const MAX_ATTESTATION = 65_536; // may carry an attestation certificate chain
const MAX_SIGNATURE = 8_192;
const MAX_USER_HANDLE = 512; // 64 bytes in WebAuthn; older rows hold other encodings
const MAX_LABEL = 64;
const MAX_TRANSPORTS = 16;

// base64url; trailing padding is tolerated, the library decodes either form.
const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isEncoded = (value: unknown, max: number): boolean =>
  typeof value === 'string' && value.length > 0 && value.length <= max && BASE64URL.test(value);

/** An optional member: absent, null (some clients serialise it so) or what `check` accepts. */
const optional = (value: unknown, check: (given: unknown) => boolean): boolean =>
  value === undefined || value === null || check(value);

const isLabel = (value: unknown): boolean =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_LABEL;

const isTransports = (value: unknown): boolean =>
  Array.isArray(value) && value.length <= MAX_TRANSPORTS && value.every(isLabel);

/** The members a registration and an authentication answer share. */
function isCredential(value: unknown): value is Json & { response: Json } {
  return (
    isObject(value) &&
    isEncoded(value.id, MAX_CREDENTIAL_ID) &&
    isEncoded(value.rawId, MAX_CREDENTIAL_ID) &&
    value.type === 'public-key' &&
    isObject(value.response) &&
    isEncoded(value.response.clientDataJSON, MAX_CLIENT_DATA) &&
    optional(value.authenticatorAttachment, isLabel) &&
    optional(value.clientExtensionResults, isObject)
  );
}

export function isRegistrationResponse(value: unknown): value is RegistrationResponseJSON {
  if (!isCredential(value)) return false;
  const { response } = value;
  return (
    isEncoded(response.attestationObject, MAX_ATTESTATION) &&
    optional(response.transports, isTransports)
  );
}

export function isAuthenticationResponse(value: unknown): value is AuthenticationResponseJSON {
  if (!isCredential(value)) return false;
  const { response } = value;
  return (
    isEncoded(response.authenticatorData, MAX_AUTHENTICATOR_DATA) &&
    isEncoded(response.signature, MAX_SIGNATURE) &&
    optional(
      response.userHandle,
      (handle) => typeof handle === 'string' && handle.length <= MAX_USER_HANDLE,
    )
  );
}

/**
 * The answer of navigator.credentials.create() as the library's type, or the
 * 400 every malformed WebAuthn answer gets (passkey-errors.ts).
 */
export function registrationResponseOf(value: unknown): RegistrationResponseJSON {
  if (!isRegistrationResponse(value)) throw passkeyMalformed();
  return value;
}

/** The answer of navigator.credentials.get(), likewise. */
export function authenticationResponseOf(value: unknown): AuthenticationResponseJSON {
  if (!isAuthenticationResponse(value)) throw passkeyMalformed();
  return value;
}
