import * as crypto from 'crypto';
import { normalizePem } from '../event-token';

/**
 * JWT_PRIVATE_KEY reaches the service as PEM, as PEM with `\n` written out
 * (a one-line env value), or as the bare base64 body. All three are the same
 * key to the signer.
 */
describe('normalizePem', () => {
  // A key for this run only.
  const pem = crypto
    .generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })
    .privateKey.trim();
  const body = pem
    .split('\n')
    .filter((line) => !line.startsWith('-----'))
    .join('');

  it('leaves a PEM as it is', () => {
    expect(normalizePem(`  ${pem}\n`)).toBe(pem);
  });

  it('reads escaped line breaks as line breaks', () => {
    expect(normalizePem(pem.replace(/\n/g, '\\n'))).toBe(pem);
  });

  it('wraps a bare base64 body in the PKCS#8 armour, 64 characters a line', () => {
    expect(normalizePem(body)).toBe(pem);
    expect(normalizePem(` ${body.slice(0, 100)}\n${body.slice(100)} `)).toBe(pem);
  });
});
