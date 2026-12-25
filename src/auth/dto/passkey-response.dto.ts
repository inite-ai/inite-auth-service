import { IsDefined } from 'class-validator';

/**
 * Body for the WebAuthn verify endpoints:
 *   - POST /v1/auth/passkey/registration/verify
 *   - POST /v1/auth/passkey/authentication/verify
 *   - POST /v1/auth/passkey/step-up/verify
 *
 * `response` is the raw WebAuthn attestation/assertion object. The DTO only
 * requires it to be present: a decorated nested class would have the global
 * whitelist pipe reject the members browsers and authenticators add as the
 * standard grows. Its shape is checked in the controller instead, by
 * `registrationResponseOf` / `authenticationResponseOf`
 * (../passkey-response.ts), which leave unknown members alone; the WebAuthn
 * library then does the cryptographic validation. Any embedded challenge is
 * ignored by the controller (the expected challenge is read from Redis), so
 * no top-level challenge field is declared.
 */
export class PasskeyResponseDto {
  @IsDefined()
  response!: Record<string, unknown>;
}
