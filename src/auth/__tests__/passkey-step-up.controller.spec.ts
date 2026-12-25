import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Request, Response } from 'express';
import { PasskeyStepUpController } from '../passkey-step-up.controller';
import { AuthService } from '../auth.service';
import type { PasskeyService } from '../passkey.service';
import { establishSession } from '../session/establish-session';
import { authenticationBody } from './passkey-response.fixture';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';

jest.mock('../session/establish-session', () => ({
  establishSession: jest.fn().mockResolvedValue(undefined),
}));

const jwt = new JwtService({ secret: 'test-only-signing-secret-of-32-chars!' });
const user = {
  id: 'user-1',
  did: 'did:key:z6Mk',
  email: 'a@example.com',
  emailVerified: true,
  name: 'A',
  metadata: { roles: ['superadmin'] },
};

/** The real AuthService token minting, with only the collaborators it does not use left out. */
function authService(env: Record<string, string>): AuthService {
  const none = undefined as never;

  return new AuthService(
    none,
    none,
    none,
    none,
    jwt,
    { get: (_k: string, d?: string) => d } as never,
    none,
    none,
    none,
    none,
    fakeSettings(env),
    undefined,
    openMailBudget(),
  );
}

function build(env: Record<string, string>, assertionOf: { id: string }, userVerified = true) {
  const passkeyService = {
    generateAuthenticationOptions: jest.fn().mockResolvedValue({ challenge: 'c' }),
    verifyAuthenticationResponse: jest
      .fn()
      .mockResolvedValue({ verified: true, user: { ...user, ...assertionOf }, userVerified }),
  } as unknown as PasskeyService;
  const config = {
    get: (k: string) => (k === 'SESSION_SECRET' ? 'secret' : undefined),
  } as unknown as ConfigService;
  return new PasskeyStepUpController(authService(env), passkeyService, config);
}

const req = {
  user: { userId: 'user-1' },
  session: { userId: 'user-1', amr: ['pwd'] },
} as unknown as Request;
const res = {} as Response;

/**
 * Issue #363: a signed-in person raises their session with a passkey of
 * their own account. It never signs anybody in.
 */
describe('passkey step-up', () => {
  beforeEach(() => (establishSession as jest.Mock).mockClear());

  it('refuses a passkey of another account and leaves the session alone', async () => {
    const controller = build({}, { id: 'somebody-else' });
    await expect(controller.verify(authenticationBody(), req, res)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(establishSession).not.toHaveBeenCalled();
  });

  it('raises the session: fido added to amr, the ceremony time recorded, the id regenerated', async () => {
    const before = Date.now();
    const body = await build({}, { id: 'user-1' }).verify(authenticationBody(), req, res);
    const bound = (establishSession as jest.Mock).mock.calls[0][2];
    expect(bound.userId).toBe('user-1');
    expect(bound.amr).toEqual(['pwd', 'fido', 'mfa']);
    expect(bound.passkeyAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(body.amr).toEqual(['pwd', 'fido', 'mfa']);
  });

  it('a bare touch (no user verification) adds fido without mfa', async () => {
    await build({}, { id: 'user-1' }, false).verify(authenticationBody(), req, res);
    expect((establishSession as jest.Mock).mock.calls[0][2].amr).toEqual(['pwd', 'fido']);
  });

  it('returns a first-party token that states the ceremony, short-lived for an operator under the rule', async () => {
    const on = await build({ OPERATOR_REQUIRES_PASSKEY: 'true' }, { id: 'user-1' }).verify(
      authenticationBody(),
      req,
      res,
    );
    const claims = jwt.decode<{ amr: string[]; auth_time: number; exp: number; iat: number }>(
      on.access_token,
    );
    expect(claims.amr).toContain('fido');
    expect(claims.auth_time).toBe(on.auth_time);
    expect(claims.exp - claims.iat).toBe(600);

    const off = await build({}, { id: 'user-1' }).verify(authenticationBody(), req, res);
    const plain = jwt.decode<{ exp: number; iat: number }>(off.access_token);
    expect(plain.exp - plain.iat).toBe(3600);
  });
});

describe('first-party tokens state a passkey ceremony only when there was one', () => {
  it('a password or code sign-in token has neither amr nor auth_time', () => {
    const claims = jwt.decode<Record<string, unknown>>(authService({}).generateTokenForUser(user));
    expect(claims.amr).toBeUndefined();
    expect(claims.auth_time).toBeUndefined();
    const weak = jwt.decode<Record<string, unknown>>(
      authService({}).generateTokenForUser(user, { amr: ['pwd'] }),
    );
    expect(weak.auth_time).toBeUndefined();
  });
});
