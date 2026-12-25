import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { refusal } from '../common/problem/refusal';

/**
 * Every way a passkey ceremony is refused. The caller reads one problem code
 * for all of them (`proof_failed`, or `conflict`) and a sentence a person can
 * act on; which check failed is the internal reason, for the security event.
 *
 * A check the WebAuthn library fails (origin, RP ID, signature, user
 * verification, an attestation it cannot read) is a refusal of what the
 * client sent, never a fault of this server: it used to surface as a 500.
 */
export const passkeyChallengeExpired = (): UnauthorizedException =>
  refusal(
    new UnauthorizedException('This passkey request expired or was already used. Try again.'),
    'proof_failed',
    'challenge_expired',
  );

export const passkeyMalformed = (): BadRequestException =>
  refusal(new BadRequestException('Malformed WebAuthn response'), 'proof_failed');

export const passkeyRegistrationFailed = (): BadRequestException =>
  refusal(new BadRequestException('The passkey could not be saved. Try again.'), 'proof_failed');

export const passkeyAlreadyRegistered = (): ConflictException =>
  refusal(new ConflictException('This passkey is already registered.'), 'conflict');

export const passkeyUnknown = (): BadRequestException =>
  refusal(
    new BadRequestException(
      'This passkey is not registered for sign-in here. Sign in with an email code, then add a passkey in account settings.',
    ),
    'proof_failed',
    'unknown_credential',
  );

export const passkeyAuthenticationFailed = (): BadRequestException =>
  refusal(
    new BadRequestException('The passkey could not be verified. Try again, or sign in another way.'),
    'proof_failed',
  );

export const passkeyCounterRegressed = (): BadRequestException =>
  refusal(
    new BadRequestException(
      'This passkey was refused: its use counter went backwards, which happens when a copy of the authenticator is in use. Sign in another way and remove it.',
    ),
    'proof_failed',
    'counter_regressed',
  );

export const passkeyNotFound = (): BadRequestException =>
  refusal(new BadRequestException('Passkey not found'), 'invalid_request');

export const lastSignInMethod = (): ConflictException =>
  refusal(
    new ConflictException(
      'This passkey is the only way into the account. Add an email address, a password or another passkey first.',
    ),
    'conflict',
  );
