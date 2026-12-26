import { BadRequestException } from '@nestjs/common';
import { AuthService } from '../auth.service';
import { assertPasswordAcceptable } from '../password-policy';
import { refusalMark } from '../../common/problem/refusal';

/** The length the pages ask for is asked for by the server too, breach check on or off. */
describe('password rule at sign-up', () => {
  it('refuses an empty or short password with a validation problem, and accepts eight characters', () => {
    for (const bad of ['', 'a', '1234567', undefined, 12345678]) {
      expect(() => assertPasswordAcceptable(bad)).toThrow(BadRequestException);
    }
    try {
      assertPasswordAcceptable('short');
    } catch (error) {
      expect(refusalMark(error)?.code).toBe('validation_failed');
    }
    expect(() => assertPasswordAcceptable('12345678')).not.toThrow();
  });

  it('a sign-up with a short password creates nothing and is not counted', async () => {
    const prisma = { user: { findUnique: jest.fn(), update: jest.fn() } };
    const identity = { createIdentity: jest.fn() };
    const policy = { assertMayRegister: jest.fn(), countSignup: jest.fn() };
    const service = new AuthService(
      prisma as never,
      identity as never,
      {} as never,
      {} as never,
      {} as never,
      { get: () => undefined } as never,
      // The breach check is off: the length rule does not depend on it.
      { assertNotBreached: async () => undefined } as never,
      {} as never,
      { isRs256Enabled: () => false } as never,
      policy as never,
    );

    await expect(service.registerWithPassword('a@mailbox.example', '')).rejects.toThrow(
      'at least 8 characters',
    );
    expect(policy.countSignup).not.toHaveBeenCalled();
    expect(identity.createIdentity).not.toHaveBeenCalled();
  });
});
