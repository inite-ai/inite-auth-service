import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { PasskeyController } from '../passkey.controller';
import type { AuthService } from '../auth.service';
import type { PasskeyService } from '../passkey.service';
import { establishSession } from '../session/establish-session';
import { authenticationBody, registrationBody } from './passkey-response.fixture';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { fakeSecondStepGate } from '../session/first-factor.test-fixture';

let secondStep: ReturnType<typeof fakeSecondStepGate>;
beforeEach(() => {
  secondStep = fakeSecondStepGate();
});
afterEach(() => secondStep.restore());

jest.mock('../session/establish-session', () => ({
  establishSession: jest.fn().mockResolvedValue(undefined),
}));

const user = { id: 'user-1', did: 'did:key:z6Mk', email: 'a@example.com', emailVerified: true, name: 'A' };

function build(userVerified: boolean) {
  const passkeyService = {
    generateAuthenticationOptions: jest.fn().mockResolvedValue({ challenge: 'c' }),
    verifyAuthenticationResponse: jest.fn().mockResolvedValue({ verified: true, user, userVerified }),
  } as unknown as PasskeyService;
  const authService = {
    generateTokenForUser: jest.fn().mockReturnValue('token'),
    notifyNewDeviceIfNeeded: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuthService;
  const config = { get: (k: string) => (k === 'SESSION_SECRET' ? 'secret' : undefined) } as unknown as ConfigService;
  return { controller: new PasskeyController(authService, passkeyService, config), passkeyService };
}

const req = { get: () => 'ua', headers: {}, ip: '127.0.0.1', socket: {} } as unknown as Request;
const res = {} as Response;

describe('PasskeyController', () => {
  beforeEach(() => (establishSession as jest.Mock).mockClear());

  it('has no unauthenticated way to create an account', () => {
    // prepare-registration minted an account with emailVerified: true for any
    // unclaimed address. New passkey accounts start with the email code now.
    expect((PasskeyController.prototype as unknown as Record<string, unknown>).preparePasskeyRegistration).toBeUndefined();
  });

  it('signs in through the shared session contract, regenerating the session', async () => {
    const { controller } = build(true);
    const body = await controller.verifyAuthentication(authenticationBody(), req, res);
    expect(establishSession).toHaveBeenCalledWith(req, res, expect.objectContaining({ userId: 'user-1' }));
    expect(body).toMatchObject({ verified: true, access_token: 'token' });
  });

  it('records mfa only when the authenticator verified the user', async () => {
    await build(true).controller.verifyAuthentication(authenticationBody(), req, res);
    expect((establishSession as jest.Mock).mock.calls[0][2].amr).toEqual(['fido', 'mfa']);

    await build(false).controller.verifyAuthentication(authenticationBody(), req, res);
    expect((establishSession as jest.Mock).mock.calls[1][2].amr).toEqual(['fido']);
  });

  it('records when the passkey ceremony happened, on the session and for the token (issue #363)', async () => {
    const before = Date.now();
    await build(true).controller.verifyAuthentication(authenticationBody(), req, res);
    const bound = (establishSession as jest.Mock).mock.calls[0][2];
    expect(bound.passkeyAt).toBeInstanceOf(Date);
    expect(bound.passkeyAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('does not scope sign-in options to an email', async () => {
    const { controller, passkeyService } = build(true);
    await controller.generateAuthenticationOptions({ email: 'a@example.com' });
    expect(passkeyService.generateAuthenticationOptions).toHaveBeenCalledWith();
  });

  // Issue #363: otherwise a password would be enough again (sign in, add a
  // passkey, step up with it).
  describe('an operator account adds a passkey only from a passkey session, under the rule', () => {
    const passkeyService = {
      generateRegistrationOptions: jest.fn().mockResolvedValue({ challenge: 'c' }),
      verifyRegistrationResponse: jest.fn().mockResolvedValue({ verified: true }),
    };
    const controllerWith = (env: Record<string, string>) =>
      new PasskeyController(
        {} as AuthService,
        passkeyService as unknown as PasskeyService,
        { get: () => 'secret' } as unknown as ConfigService,
        fakeSettings(env),
      );
    const principal = (metadata: Record<string, unknown>, passkeyAt: Date | null) =>
      ({ kind: 'user', userId: 'user-1', metadata, scope: new Set(), passkeyAt }) as never;
    const ON = { OPERATOR_REQUIRES_PASSKEY: 'true' };
    const operator = { roles: ['superadmin'] };

    beforeEach(() => jest.clearAllMocks());

    it('refused for an operator on a password session, at options and at verify', async () => {
      const controller = controllerWith(ON);
      await expect(controller.generateRegistrationOptions('user-1', principal(operator, null))).rejects.toMatchObject({
        response: { error: 'passkey_step_up_required' },
      });
      await expect(
        controller.verifyRegistration('user-1', { response: {} } as never, principal(operator, null)),
      ).rejects.toMatchObject({ response: { error: 'passkey_step_up_required' } });
      expect(passkeyService.generateRegistrationOptions).not.toHaveBeenCalled();
      expect(passkeyService.verifyRegistrationResponse).not.toHaveBeenCalled();
    });

    it('allowed for an operator in a fresh passkey session', async () => {
      const fresh = new Date(Date.now() - 60_000);
      await controllerWith(ON).verifyRegistration('user-1', registrationBody(), principal(operator, fresh));
      expect(passkeyService.verifyRegistrationResponse).toHaveBeenCalled();
    });

    it('never held for an ordinary account, or with the rule off', async () => {
      await controllerWith(ON).generateRegistrationOptions('user-1', principal({ roles: ['user'] }, null));
      await controllerWith({}).generateRegistrationOptions('user-1', principal(operator, null));
      expect(passkeyService.generateRegistrationOptions).toHaveBeenCalledTimes(2);
    });
  });
});
