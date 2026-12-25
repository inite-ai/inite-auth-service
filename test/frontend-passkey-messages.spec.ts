import { isPasskeyAbort, passkeyFailureMessage } from '../frontend/lib/passkey-messages';

/**
 * What the sign-in and account pages say when a passkey ceremony does not
 * finish (frontend/lib/passkey-messages.ts). The frontend has no test runner
 * of its own, and the helper has no imports, so it is held here.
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

  it.each([
    ['passkey_unknown', /not registered for sign-in here/i],
    ['passkey_challenge_expired', /expired/i],
    ['passkey_verification_failed', /could not be verified/i],
    ['passkey_counter_regressed', /copy of the authenticator/i],
    ['passkey_already_registered', /already registered/i],
    ['last_sign_in_method', /only way into the account/i],
  ])('the server code %s has its own sentence', (error, expected) => {
    expect(passkeyFailureMessage(server(400, { error, message: 'x' }), 'signin')).toMatch(expected);
  });

  it('a refusal the server worded is shown as worded; a fault of the server is not', () => {
    expect(passkeyFailureMessage(server(401, { message: 'Invalid credentials' }), 'signin')).toBe(
      'Invalid credentials',
    );
    expect(passkeyFailureMessage(server(500, { message: 'Internal server error' }), 'signin')).toMatch(
      /sign-in failed/i,
    );
    expect(passkeyFailureMessage(server(429, {}), 'signin')).toMatch(/too many attempts/i);
  });

  it('anything else still says something', () => {
    expect(passkeyFailureMessage(undefined, 'create')).toMatch(/not created/i);
    expect(passkeyFailureMessage(new Error('WebAuthn is not supported in this browser'), 'signin')).toMatch(
      /does not support passkeys/i,
    );
  });
});
