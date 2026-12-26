import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { PasskeyController } from '../passkey.controller';
import { PasskeyStepUpController } from '../passkey-step-up.controller';
import type { AuthService } from '../auth.service';
import type { PasskeyService } from '../passkey.service';
import { establishSession } from '../session/establish-session';
import { problemDocument } from '../../common/problem/problem';
import { emitSecurityEvent } from '../../security-events/emit';
import { authenticationBody, browserAuthentication, registrationBody } from './passkey-response.fixture';
import { fakeSecondStepGate } from '../session/first-factor.test-fixture';

let secondStep: ReturnType<typeof fakeSecondStepGate>;
beforeEach(() => {
  secondStep = fakeSecondStepGate();
});
afterEach(() => secondStep.restore());

jest.mock('../session/establish-session', () => ({
  establishSession: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../security-events/emit', () => ({ emitSecurityEvent: jest.fn() }));

const user = { id: 'user-1', did: 'did:key:z6Mk', email: 'a@example.com', emailVerified: true, name: 'A' };

function build() {
  const passkeyService = {
    verifyRegistrationResponse: jest.fn().mockResolvedValue({ verified: true, passkeyId: 'pk-1' }),
    verifyAuthenticationResponse: jest.fn().mockResolvedValue({ verified: true, user, userVerified: true }),
  };
  const authService = {
    generateTokenForUser: jest.fn().mockReturnValue('token'),
    notifyNewDeviceIfNeeded: jest.fn().mockResolvedValue(undefined),
  };
  const config = { get: () => 'secret' } as unknown as ConfigService;
  const collaborators = [
    authService as unknown as AuthService,
    passkeyService as unknown as PasskeyService,
    config,
  ] as const;
  return {
    passkeyService,
    authService,
    passkey: new PasskeyController(...collaborators),
    stepUp: new PasskeyStepUpController(...collaborators),
  };
}

const req = {
  get: () => 'ua',
  headers: {},
  ip: '127.0.0.1',
  socket: {},
  user: { userId: 'user-1' },
  session: { userId: 'user-1', amr: ['pwd'] },
} as unknown as Request;
const res = {} as Response;

/** What the global validation pipe lets through: `response` present, of any shape. */
const MALFORMED: Array<[string, unknown]> = [
  ['an empty object', {}],
  ['an id and an empty response', { id: 'x', response: {} }],
  ['an array', [browserAuthentication()]],
  ['a string', 'public-key'],
  ['a number where a signature belongs', { ...browserAuthentication(), response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 7 } }],
  ['another credential type', { ...browserAuthentication(), type: 'password' }],
];

const refusalOf = async (attempt: Promise<unknown>) => {
  const thrown: unknown = await attempt.then(
    () => undefined,
    (error: unknown) => error,
  );
  const { status, body } = problemDocument(thrown);
  return [status, body.code, body.detail];
};

const REFUSED = [400, 'proof_failed', 'Malformed WebAuthn response'];

/**
 * A WebAuthn body of the wrong shape answers 400 at the controller: neither
 * the passkey service nor the WebAuthn library behind it is given it.
 */
describe('a malformed WebAuthn body is refused before the passkey service', () => {
  beforeEach(() => jest.clearAllMocks());

  describe.each(MALFORMED)('%s', (_what, response) => {
    const body = { response } as never;

    it('sign-in: 400, no session, no token', async () => {
      const { passkey, passkeyService, authService } = build();
      expect(await refusalOf(passkey.verifyAuthentication(body, req, res))).toEqual(REFUSED);
      expect(passkeyService.verifyAuthenticationResponse).not.toHaveBeenCalled();
      expect(authService.generateTokenForUser).not.toHaveBeenCalled();
      expect(establishSession).not.toHaveBeenCalled();
    });

    it('step-up: 400, the session is not raised', async () => {
      const { stepUp, passkeyService, authService } = build();
      expect(await refusalOf(stepUp.verify(body, req, res))).toEqual(REFUSED);
      expect(passkeyService.verifyAuthenticationResponse).not.toHaveBeenCalled();
      expect(authService.generateTokenForUser).not.toHaveBeenCalled();
      expect(establishSession).not.toHaveBeenCalled();
    });

    it('registration: 400, recorded as a refused ceremony of that account', async () => {
      const { passkey, passkeyService } = build();
      expect(await refusalOf(passkey.verifyRegistration('user-1', body))).toEqual(REFUSED);
      expect(passkeyService.verifyRegistrationResponse).not.toHaveBeenCalled();
      expect(emitSecurityEvent).toHaveBeenCalledTimes(1);
      expect(emitSecurityEvent).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'passkey.refused', subjectUserId: 'user-1', reason: 'proof_failed' }),
      );
    });
  });

  it('a registration answer is not accepted where an assertion is expected, nor the reverse', async () => {
    const { passkey, stepUp, passkeyService } = build();
    expect(await refusalOf(passkey.verifyAuthentication(registrationBody(), req, res))).toEqual(REFUSED);
    expect(await refusalOf(stepUp.verify(registrationBody(), req, res))).toEqual(REFUSED);
    expect(await refusalOf(passkey.verifyRegistration('user-1', authenticationBody()))).toEqual(REFUSED);
    expect(passkeyService.verifyAuthenticationResponse).not.toHaveBeenCalled();
    expect(passkeyService.verifyRegistrationResponse).not.toHaveBeenCalled();
  });

  it('a well-formed answer reaches the service as the object the client sent', async () => {
    const { passkey, stepUp, passkeyService } = build();
    const assertion = authenticationBody();
    await passkey.verifyAuthentication(assertion, req, res);
    expect(passkeyService.verifyAuthenticationResponse.mock.calls[0][0]).toBe(assertion.response);

    const raised = authenticationBody();
    await stepUp.verify(raised, req, res);
    expect(passkeyService.verifyAuthenticationResponse.mock.calls[1][0]).toBe(raised.response);

    const attestation = registrationBody();
    await passkey.verifyRegistration('user-1', attestation);
    expect(passkeyService.verifyRegistrationResponse.mock.calls[0][1]).toBe(attestation.response);
    expect(emitSecurityEvent).not.toHaveBeenCalled();
  });
});
