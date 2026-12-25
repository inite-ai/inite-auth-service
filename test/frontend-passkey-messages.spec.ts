import { isPasskeyAbort, passkeyFailureMessage } from '../frontend/lib/passkey-messages';

/**
 * What the sign-in and account pages say when a passkey ceremony does not
 * finish (frontend/lib/passkey-messages.ts). The frontend has no test runner
 * of its own, and the helper needs no browser, so it is held here.
 */
describe('a passkey ceremony that does not finish is explained', () => {
  const browser = (name: string, message = '') => Object.assign(new Error(message), { name });
  const server = (status: number, data: Record<string, unknown>) => ({ response: { status, data } });

  it('says nothing when the page itself replaced the request', () => {
    expect(isPasskeyAbort(browser('AbortError'))).toBe(true);
    expect(passkeyFailureMessage(browser('AbortError'), 'signin')).toBeNull();
    expect(passkeyFailureMessage({ code: 'ERROR_CEREMONY_ABORTED' }, 'signin')).toBeNull();
  });

  it('a closed or timed-out prompt names the way on, per ceremony', () => {
    const closed = browser('NotAllowedError');
    expect(passkeyFailureMessage(closed, 'signin')).toMatch(/no passkey for this site.*email code/i);
    expect(passkeyFailureMessage(closed, 'create')).toMatch(/not created/i);
    expect(passkeyFailureMessage(closed, 'confirm')).toMatch(/not confirmed/i);
  });

  it('an authenticator that already holds one says so', () => {
    expect(passkeyFailureMessage(browser('InvalidStateError'), 'create')).toMatch(/already has a passkey/i);
  });

  it('a refusal is shown as the server worded it, in a problem document or the older body', () => {
    const detail = 'This passkey is not registered for sign-in here.';
    expect(
      passkeyFailureMessage(server(400, { status: 400, code: 'proof_failed', detail }), 'signin'),
    ).toBe(detail);
    expect(passkeyFailureMessage(server(401, { message: 'Invalid credentials' }), 'signin')).toBe(
      'Invalid credentials',
    );
  });

  it('a fault of the server and a rate limit have their own sentence', () => {
    expect(
      passkeyFailureMessage(server(500, { status: 500, detail: 'Internal error.' }), 'signin'),
    ).toMatch(/sign-in failed/i);
    expect(passkeyFailureMessage(server(429, {}), 'create')).toMatch(/too many attempts/i);
    expect(passkeyFailureMessage(server(400, {}), 'confirm')).toMatch(/confirmation failed/i);
  });

  it('anything else still says something', () => {
    expect(passkeyFailureMessage(undefined, 'create')).toMatch(/not created/i);
    expect(passkeyFailureMessage(new Error('WebAuthn is not supported in this browser'), 'signin')).toMatch(
      /does not support passkeys/i,
    );
  });
});
