import { BadRequestException } from '@nestjs/common';
import { refusal } from '../common/problem/refusal';

/** The shortest password an account can be given, at sign-up and at a reset. */
export const PASSWORD_MIN_LENGTH = 8;

/**
 * The rule the sign-in pages state, held by the server as well: a request
 * that does not come from those pages gets the same answer. The breach check
 * (HibpService) is separate and can be switched off; this cannot.
 */
export function assertPasswordAcceptable(password: unknown): void {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    throw refusal(
      new BadRequestException(`Password must be at least ${PASSWORD_MIN_LENGTH} characters long`),
      'validation_failed',
    );
  }
}
