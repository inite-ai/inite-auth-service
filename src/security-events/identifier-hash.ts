import { emailIdentifierHash, identifierHash } from '../common/identifier-hash';
import { recipientDomain } from '../common/mail-budget/mail-address';

// The key and the hash are common/identifier-hash.ts: a log line hashes an
// identifier under the same key, so it can be matched with an event.
export { configureIdentifierHashKey, identifierHash } from '../common/identifier-hash';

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
  return { identifierHash: emailIdentifierHash(address), emailDomain: domain };
}

/** A wallet address or another identifier that is not an e-mail address. */
export function plainRef(kind: string, value: unknown): IdentifierRef | null {
  if (typeof value !== 'string' || !value.trim() || value.length > 320) return null;
  return { identifierHash: identifierHash(`${kind}:${value.trim().toLowerCase()}`) };
}
