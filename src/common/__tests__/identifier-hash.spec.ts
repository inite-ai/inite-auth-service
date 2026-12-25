import { createHash, createHmac, hkdfSync } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { emailRef } from '../../security-events/identifier-hash';
import { SecurityEventsService } from '../../security-events/security-events.service';
import {
  configureIdentifierHashKey,
  configureIdentifierHashKeyFromEnv,
  emailIdentifierHash,
  identifierHash,
} from '../identifier-hash';
import { emailHash, identifierHash as logIdentifierHash, redactFields, redactText } from '../log-redact';

const ADDRESS = 'some.person@example.test';
const SESSION = 'session-id-0123456789abcdef';
const SECRET = 'unit-test-secret-not-a-real-one';
const OTHER_SECRET = 'another-unit-test-secret-not-real';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** The derivation, written out a second time: what a replica or a restart must arrive at. */
function expected(secret: string, normalised: string): string {
  const key = Buffer.from(
    hkdfSync('sha256', secret, Buffer.alloc(0), 'inite-auth:security-events:identifier-hash:v1', 32),
  );
  return createHmac('sha256', key).update(normalised).digest('hex').slice(0, 32);
}

describe('the keyed hash of an identifier', () => {
  afterEach(() => configureIdentifierHashKey(SECRET));

  it('is the HMAC under a key derived from the secret, the same in every process', () => {
    configureIdentifierHashKey(SECRET);
    expect(identifierHash(`email:${ADDRESS}`)).toBe(expected(SECRET, `email:${ADDRESS}`));
    expect(emailIdentifierHash(ADDRESS)).toBe(expected(SECRET, `email:${ADDRESS}`));
    // Configured again (another replica, a restart): the same value.
    configureIdentifierHashKey(SECRET);
    expect(emailIdentifierHash(ADDRESS)).toBe(expected(SECRET, `email:${ADDRESS}`));
  });

  it('cannot be computed from the address alone, and changes with the secret', () => {
    configureIdentifierHashKey(SECRET);
    const underOne = { email: emailHash(ADDRESS), session: logIdentifierHash(SESSION) };
    for (const guess of [ADDRESS, `email:${ADDRESS}`, SESSION]) {
      expect(sha256(guess)).not.toContain(underOne.email);
      expect(sha256(guess)).not.toContain(underOne.session);
    }
    configureIdentifierHashKey(OTHER_SECRET);
    expect(emailHash(ADDRESS)).not.toBe(underOne.email);
    expect(logIdentifierHash(SESSION)).not.toBe(underOne.session);
  });

  it('gives a log line the first 16 characters of what an event carries for the same mailbox', () => {
    configureIdentifierHashKey(SECRET);
    const inEvent = emailRef(ADDRESS)?.identifierHash;
    expect(inEvent).toBe(expected(SECRET, `email:${ADDRESS}`));
    expect(emailHash(ADDRESS)).toBe(inEvent?.slice(0, 16));
    expect(redactFields({ email: ` ${ADDRESS.toUpperCase()} ` }, 'info')).toEqual({
      emailHash: inEvent?.slice(0, 16),
    });
    expect(redactText(`refused for ${ADDRESS}`)).toBe(`refused for email:${inEvent?.slice(0, 16)}`);
    // One mailbox, however it was spelled.
    expect(emailHash('some.person+tag@example.test')).toBe(emailHash(ADDRESS));
  });

  it('reads the secrets the application reads, in the same order', () => {
    const environments: Array<Record<string, string>> = [
      { REFRESH_TOKEN_HMAC_SECRET: 'r-dummy', SESSION_SECRET: 's-dummy', JWT_SECRET: 'j-dummy' },
      { SESSION_SECRET: 's-dummy', JWT_SECRET: 'j-dummy' },
      { JWT_SECRET: 'j-dummy' },
      { REFRESH_TOKEN_HMAC_SECRET: '', SESSION_SECRET: 's-dummy' },
    ];
    for (const env of environments) {
      configureIdentifierHashKey(OTHER_SECRET);
      configureIdentifierHashKeyFromEnv(env);
      const fromEnv = emailIdentifierHash(ADDRESS);

      configureIdentifierHashKey(OTHER_SECRET);
      const config = { get: (name: string) => env[name] } as unknown as ConfigService;
      const service = new SecurityEventsService({ insert: jest.fn() } as never, undefined, config);
      expect(emailIdentifierHash(ADDRESS)).toBe(fromEnv);
      expect(fromEnv).not.toBe(expected(OTHER_SECRET, `email:${ADDRESS}`));
      service.onModuleDestroy();
    }
  });

  it('keeps the key it has when the environment holds no secret', () => {
    configureIdentifierHashKey(SECRET);
    configureIdentifierHashKeyFromEnv({});
    expect(emailIdentifierHash(ADDRESS)).toBe(expected(SECRET, `email:${ADDRESS}`));
  });
});
