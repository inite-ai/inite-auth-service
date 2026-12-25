import { BadRequestException } from '@nestjs/common';
import {
  authenticationResponseOf,
  isAuthenticationResponse,
  isRegistrationResponse,
  registrationResponseOf,
} from '../passkey-response';
import { problemDocument } from '../../common/problem/problem';
import { browserAuthentication, browserRegistration } from './passkey-response.fixture';

type Json = Record<string, unknown>;

/** A copy of a well-formed answer with one thing changed. */
function changed(base: () => Json, change: (answer: Json, inner: Json) => void): Json {
  const answer = structuredClone(base());
  change(answer, answer.response as Json);
  return answer;
}

/**
 * The verify endpoints used to hand the request body to the WebAuthn library
 * under a cast. The shape is now checked first; what a browser sends is not
 * narrowed by it.
 */
describe('the shape of a WebAuthn answer is checked before it is typed', () => {
  describe('what a browser sends passes, and passes untouched', () => {
    it('a registration answer, with the Level 3 members the server does not read', () => {
      const answer = browserRegistration();
      const before = structuredClone(answer);
      const typed = registrationResponseOf(answer);
      expect(typed).toBe(answer);
      expect(typed).toEqual(before);
      expect((typed.response as unknown as Json).publicKeyAlgorithm).toBe(-7);
    });

    it('an authentication answer, with a member no standard names yet', () => {
      const answer = browserAuthentication();
      const before = structuredClone(answer);
      const typed = authenticationResponseOf(answer);
      expect(typed).toBe(answer);
      expect(typed).toEqual(before);
      expect((typed as unknown as Json).somethingNew).toEqual({ nested: [1, 2, 3] });
    });

    it.each([
      ['no optional member at all', (a: Json, r: Json) => {
        delete a.authenticatorAttachment;
        delete a.clientExtensionResults;
        delete r.transports;
        delete r.userHandle;
      }],
      ['optional members sent as null', (a: Json, r: Json) => {
        a.authenticatorAttachment = null;
        a.clientExtensionResults = null;
        r.transports = null;
        r.userHandle = null;
      }],
      ['padded base64url', (a: Json) => {
        a.id = 'YWJjZA==';
        a.rawId = 'YWJjZA==';
      }],
      ['a transport this server has not heard of', (_a: Json, r: Json) => {
        r.transports = ['smart-card', 'something-new'];
      }],
    ])('%s', (_what, change) => {
      expect(isRegistrationResponse(changed(browserRegistration, change))).toBe(true);
      expect(isAuthenticationResponse(changed(browserAuthentication, change))).toBe(true);
    });
  });

  describe('a body that is not a credential is refused', () => {
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['a string', 'public-key'],
      ['a number', 7],
      ['an empty object', {}],
      ['an array', []],
      ['an array holding a well-formed answer', [browserAuthentication()]],
      ['an id and an empty response', { id: 'x', response: {} }],
    ])('%s', (_what, body) => {
      expect(isRegistrationResponse(body)).toBe(false);
      expect(isAuthenticationResponse(body)).toBe(false);
    });
  });

  const long = (length: number): string => 'A'.repeat(length);

  // Each row breaks one member both kinds of answer carry.
  const shared: Array<[string, (answer: Json, inner: Json) => void]> = [
    ['id missing', (a) => delete a.id],
    ['id empty', (a) => (a.id = '')],
    ['id not a string', (a) => (a.id = 12345)],
    ['id not base64url', (a) => (a.id = 'not base64url!')],
    ['id plain base64', (a) => (a.id = 'ab+/cd')],
    ['id oversized', (a) => (a.id = long(1367))],
    ['rawId missing', (a) => delete a.rawId],
    ['rawId an object', (a) => (a.rawId = { 0: 1 })],
    ['rawId oversized', (a) => (a.rawId = long(1367))],
    ['type missing', (a) => delete a.type],
    ['type wrong', (a) => (a.type = 'password')],
    ['type in another case', (a) => (a.type = 'Public-Key')],
    ['response missing', (a) => delete a.response],
    ['response null', (a) => (a.response = null)],
    ['response a string', (a) => (a.response = 'e30')],
    ['response an array', (a) => (a.response = [])],
    ['clientDataJSON missing', (_a, r) => delete r.clientDataJSON],
    ['clientDataJSON an object', (_a, r) => (r.clientDataJSON = { type: 'webauthn.get' })],
    ['clientDataJSON empty', (_a, r) => (r.clientDataJSON = '')],
    ['clientDataJSON oversized', (_a, r) => (r.clientDataJSON = long(16_385))],
    ['authenticatorAttachment not a string', (a) => (a.authenticatorAttachment = ['platform'])],
    ['authenticatorAttachment oversized', (a) => (a.authenticatorAttachment = long(65))],
    ['clientExtensionResults a string', (a) => (a.clientExtensionResults = 'none')],
    ['clientExtensionResults an array', (a) => (a.clientExtensionResults = [])],
  ];

  describe('a registration answer with a member the library needs missing or wrong is refused', () => {
    it.each([
      ...shared,
      ['attestationObject missing', (_a: Json, r: Json) => delete r.attestationObject],
      ['attestationObject a number', (_a: Json, r: Json) => (r.attestationObject = 1)],
      ['attestationObject not base64url', (_a: Json, r: Json) => (r.attestationObject = '<cbor>')],
      ['attestationObject oversized', (_a: Json, r: Json) => (r.attestationObject = long(65_537))],
      ['transports a string', (_a: Json, r: Json) => (r.transports = 'usb')],
      ['transports holding a non-string', (_a: Json, r: Json) => (r.transports = ['usb', 1])],
      ['transports too many', (_a: Json, r: Json) => (r.transports = Array(17).fill('usb'))],
      ['a transport oversized', (_a: Json, r: Json) => (r.transports = [long(65)])],
    ])('%s', (_what, change) => {
      expect(isRegistrationResponse(changed(browserRegistration, change))).toBe(false);
    });

    it('an authentication answer is not a registration answer', () => {
      expect(isRegistrationResponse(browserAuthentication())).toBe(false);
    });
  });

  describe('an authentication answer with a member the library needs missing or wrong is refused', () => {
    it.each([
      ...shared,
      ['authenticatorData missing', (_a: Json, r: Json) => delete r.authenticatorData],
      ['authenticatorData null', (_a: Json, r: Json) => (r.authenticatorData = null)],
      ['authenticatorData oversized', (_a: Json, r: Json) => (r.authenticatorData = long(16_385))],
      ['signature missing', (_a: Json, r: Json) => delete r.signature],
      ['signature an array', (_a: Json, r: Json) => (r.signature = [1, 2, 3])],
      ['signature not base64url', (_a: Json, r: Json) => (r.signature = 'a signature')],
      ['signature oversized', (_a: Json, r: Json) => (r.signature = long(8_193))],
      ['userHandle a number', (_a: Json, r: Json) => (r.userHandle = 42)],
      ['userHandle oversized', (_a: Json, r: Json) => (r.userHandle = long(513))],
    ])('%s', (_what, change) => {
      expect(isAuthenticationResponse(changed(browserAuthentication, change))).toBe(false);
    });

    it('a registration answer without a signature is not an authentication answer', () => {
      const answer = changed(browserRegistration, (_a, r) => delete r.authenticatorData);
      expect(isAuthenticationResponse(answer)).toBe(false);
    });
  });

  it('the caps are the longest value still accepted', () => {
    expect(isAuthenticationResponse(changed(browserAuthentication, (a) => (a.id = long(1366))))).toBe(true);
    expect(
      isRegistrationResponse(changed(browserRegistration, (_a, r) => (r.attestationObject = long(65_536)))),
    ).toBe(true);
  });

  it('a refused answer is the 400 problem every malformed WebAuthn answer gets, and repeats nothing sent', () => {
    for (const refuse of [
      () => registrationResponseOf({ id: 'x', response: { clientDataJSON: 'secret-looking-value' } }),
      () => authenticationResponseOf(['secret-looking-value']),
    ]) {
      let thrown: unknown;
      try {
        refuse();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(BadRequestException);
      const { status, body } = problemDocument(thrown);
      expect([status, body.code, body.detail]).toEqual([400, 'proof_failed', 'Malformed WebAuthn response']);
      expect(JSON.stringify(body)).not.toContain('secret-looking-value');
    }
  });
});
