import { BadRequestException } from '@nestjs/common';
import { refusal } from '../common/problem/refusal';

/** The shortest password an account can be given: at sign-up, at a reset and at a change. */
export const PASSWORD_MIN_LENGTH = 8;

/**
 * The one password rule: length, and no composition rule (NIST SP 800-63B
 * §3.1.1.2 asks for none). The pages state it and the server holds it: a request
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
