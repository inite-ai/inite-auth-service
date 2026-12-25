import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { FRONTEND } from './env';

/**
 * A software WebAuthn authenticator and the browser half of both ceremonies.
 *
 * It holds real P-256 keys and builds the same bytes a browser hands the
 * login UI: `clientDataJSON`, authenticator data, a CBOR attestation object
 * (`fmt: none`, as synced passkeys send) and an ECDSA assertion signature.
 * The server under test verifies them with nothing stubbed. Each knob below
 * is one thing a real authenticator or browser can differ in.
 */

const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const sha256 = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest();

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;
const FLAG_AT = 0x40;

/** CBOR, only the shapes an attestation object and a COSE key are made of. */
function cborHead(major: number, n: number): Buffer {
  const m = major << 5;
  if (n < 24) return Buffer.from([m | n]);
  if (n < 256) return Buffer.from([m | 24, n]);
  return Buffer.from([m | 25, n >> 8, n & 0xff]);
}
const cborInt = (n: number): Buffer => (n >= 0 ? cborHead(0, n) : cborHead(1, -1 - n));
const cborBytes = (b: Uint8Array): Buffer => Buffer.concat([cborHead(2, b.length), b]);
const cborText = (s: string): Buffer => Buffer.concat([cborHead(3, Buffer.byteLength(s)), Buffer.from(s)]);
const cborMap = (pairs: Array<[Buffer, Buffer]>): Buffer =>
  Buffer.concat([cborHead(5, pairs.length), ...pairs.flat()]);

export interface CreationOptions {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  excludeCredentials?: Array<{ id: string }>;
  authenticatorSelection?: { residentKey?: string; userVerification?: string };
  attestation?: string;
}

export interface RequestOptions {
  challenge: string;
  rpId?: string;
  allowCredentials?: Array<{ id: string }>;
  userVerification?: string;
}

interface Held {
  id: Buffer;
  rpId: string;
  userHandle: string;
  privateKey: KeyObject;
  counter: number;
}

export interface Ceremony {
  /** The page's origin, as the browser writes it into clientDataJSON. */
  origin?: string;
  /** False: a touch without biometric or PIN. */
  userVerified?: boolean;
  /** Sign this challenge instead of the one in the options. */
  challenge?: string;
  /** Answer with this counter value instead of the next one. */
  counter?: number;
  /** Which held credential answers (default: the newest for the RP). */
  credentialId?: string;
  /** State this user handle instead of the one the credential was made for. */
  userHandle?: string;
}

export class SoftwareAuthenticator {
  private readonly held: Held[] = [];

  /**
   * @param synced a passkey that is backed up (iCloud Keychain, Google
   * Password Manager): the backup flags are set and the counter stays 0.
   */
  constructor(private readonly synced = true) {}

  /** navigator.credentials.create(), answered as RegistrationResponseJSON. */
  create(options: CreationOptions, how: Ceremony = {}): Record<string, unknown> {
    const rpId = options.rp.id ?? new URL(how.origin ?? FRONTEND).hostname;
    const excluded = new Set((options.excludeCredentials ?? []).map((c) => c.id));
    if (this.held.some((c) => excluded.has(b64u(c.id)))) {
      // What a browser raises when the authenticator already holds one.
      throw Object.assign(new Error('The authenticator was previously registered'), {
        name: 'InvalidStateError',
      });
    }
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const credential: Held = {
      id: randomBytes(32),
      rpId,
      userHandle: options.user.id,
      privateKey,
      counter: 0,
    };
    this.held.push(credential);

    const cose = cborMap([
      [cborInt(1), cborInt(2)], // kty: EC2
      [cborInt(3), cborInt(-7)], // alg: ES256
      [cborInt(-1), cborInt(1)], // crv: P-256
      [cborInt(-2), cborBytes(Buffer.from(jwk.x!, 'base64url'))],
      [cborInt(-3), cborBytes(Buffer.from(jwk.y!, 'base64url'))],
    ]);
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(credential.id.length);
    const authData = Buffer.concat([
      this.authenticatorData(credential, FLAG_AT, how),
      Buffer.alloc(16), // aaguid: zeros, as `none` attestation leaves it
      idLength,
      credential.id,
      cose,
    ]);
    const attestationObject = cborMap([
      [cborText('fmt'), cborText('none')],
      [cborText('attStmt'), cborMap([])],
      [cborText('authData'), cborBytes(authData)],
    ]);
    return {
      id: b64u(credential.id),
      rawId: b64u(credential.id),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(this.clientData('webauthn.create', options.challenge, how)),
        attestationObject: b64u(attestationObject),
        transports: this.synced ? ['internal', 'hybrid'] : ['usb'],
      },
    };
  }

  /** navigator.credentials.get(), answered as AuthenticationResponseJSON. */
  get(options: RequestOptions, how: Ceremony = {}): Record<string, unknown> {
    const rpId = options.rpId ?? new URL(how.origin ?? FRONTEND).hostname;
    const allowed = options.allowCredentials?.map((c) => c.id);
    const credential = [...this.held]
      .reverse()
      .find(
        (c) =>
          c.rpId === rpId &&
          (!how.credentialId || b64u(c.id) === how.credentialId) &&
          (!allowed || allowed.length === 0 || allowed.includes(b64u(c.id))),
      );
    if (!credential) {
      throw Object.assign(new Error('No passkey for this site'), { name: 'NotAllowedError' });
    }
    if (!this.synced) credential.counter += 1;
    const authenticatorData = this.authenticatorData(credential, 0, how);
    const clientDataJSON = this.clientData('webauthn.get', options.challenge, how);
    const signature = createSign('SHA256')
      .update(Buffer.concat([authenticatorData, sha256(clientDataJSON)]))
      .sign(credential.privateKey);
    return {
      id: b64u(credential.id),
      rawId: b64u(credential.id),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(clientDataJSON),
        authenticatorData: b64u(authenticatorData),
        signature: b64u(signature),
        userHandle: how.userHandle ?? credential.userHandle,
      },
    };
  }

  /** The ids this authenticator holds, newest last. */
  credentialIds(): string[] {
    return this.held.map((c) => b64u(c.id));
  }

  private clientData(type: string, challenge: string, how: Ceremony): Buffer {
    return Buffer.from(
      JSON.stringify({
        type,
        challenge: how.challenge ?? challenge,
        origin: how.origin ?? FRONTEND,
        crossOrigin: false,
      }),
    );
  }

  private authenticatorData(credential: Held, extraFlags: number, how: Ceremony): Buffer {
    const flags =
      FLAG_UP |
      (how.userVerified === false ? 0 : FLAG_UV) |
      (this.synced ? FLAG_BE | FLAG_BS : 0) |
      extraFlags;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(how.counter ?? credential.counter);
    return Buffer.concat([sha256(credential.rpId), Buffer.from([flags]), counter]);
  }
}
