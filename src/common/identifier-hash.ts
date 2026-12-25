import { createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { canonicalAddress } from './mail-budget/mail-address';

const INFO = 'inite-auth:security-events:identifier-hash:v1';

/**
 * The key identifiers are hashed under, for security events and for log
 * lines alike. Until it is configured (main.ts before the application is
 * built, SecurityEventsService at boot) it is random per process: a unit
 * test or a script still gets stable hashes within its run, and nothing is
 * ever hashed without a key.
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

/**
 * The same, from the environment, for the lines written before the
 * application exists. It reads the secrets SecurityEventsService reads, in
 * its order, so both arrive at one key.
 */
export function configureIdentifierHashKeyFromEnv(env: Record<string, string | undefined>): void {
  const secret = env.REFRESH_TOKEN_HMAC_SECRET || env.SESSION_SECRET || env.JWT_SECRET;
  if (secret) configureIdentifierHashKey(secret);
}

/** A keyed hash (HMAC-SHA256, 128 bits as hex) of an identifier that is already in its normal form. */
export function identifierHash(normalised: string): string {
  return createHmac('sha256', key).update(normalised).digest('hex').slice(0, 32);
}

/**
 * The keyed hash of an e-mail address in its counted form (lower case, no
 * `+tag`, Gmail dots removed: mail-address.ts). Every spelling of one
 * mailbox has one hash, in an event and in a log line.
 */
export function emailIdentifierHash(address: string): string {
  return identifierHash(`email:${canonicalAddress(address)}`);
}
