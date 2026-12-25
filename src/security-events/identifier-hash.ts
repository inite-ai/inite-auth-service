import { createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { canonicalAddress, recipientDomain } from '../common/mail-budget/mail-address';

const INFO = 'inite-auth:security-events:identifier-hash:v1';

/**
 * The key identifiers are hashed under. Until the application configures it
 * (SecurityEventsService, at boot) it is random per process: a unit test or
 * a script still gets stable hashes within its run, and nothing is ever
 * hashed without a key.
 */
let key: Buffer = randomBytes(32);

/**
 * Derive the key from a secret this deployment already has (HKDF-SHA256,
 * with a label of its own, so the result is of no use where the secret
 * itself is used). Every replica derives the same key from the same secret;
 * replacing the secret starts a new series of hashes.
 */
export function configureIdentifierHashKey(secret: string): void {
  key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), INFO, 32));
}

/** A keyed hash (HMAC-SHA256, 128 bits as hex) of an identifier that is already in its normal form. */
export function identifierHash(normalised: string): string {
  return createHmac('sha256', key).update(normalised).digest('hex').slice(0, 32);
}

export interface IdentifierRef {
  /** The same for every spelling of one mailbox, and of no use without the key. */
  identifierHash: string;
  /** The mailbox provider, in clear: which domain, never whose mailbox. */
  emailDomain?: string;
}

/**
 * What an event says of an e-mail address: the keyed hash of its counted
 * form (lower case, no `+tag`, Gmail dots removed: mail-address.ts) and its
 * domain. Attempts against one mailbox share a hash however it was spelled.
 */
export function emailRef(email: unknown): IdentifierRef | null {
  if (typeof email !== 'string') return null;
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at < 1 || at === address.length - 1 || address.length > 320) return null;
  const domain = recipientDomain(address).replace(/[^a-z0-9.-]/g, '').slice(0, 200);
  return { identifierHash: identifierHash(`email:${canonicalAddress(address)}`), emailDomain: domain };
}

/** A wallet address or another identifier that is not an e-mail address. */
export function plainRef(kind: string, value: unknown): IdentifierRef | null {
  if (typeof value !== 'string' || !value.trim() || value.length > 320) return null;
  return { identifierHash: identifierHash(`${kind}:${value.trim().toLowerCase()}`) };
}
