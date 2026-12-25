import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import type {
  RegistrationResponseJSON,
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/types';
import { isoUint8Array, isoBase64URL } from '@simplewebauthn/server/helpers';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis.service';
import { assertAccountActive } from '../account/account-state';
import { refusal } from '../common/problem/refusal';

// WebAuthn challenge replay protection: server-issued challenges are stored
// in Redis with a 5-minute TTL and consumed atomically (getDel) on verify.
// Per WebAuthn spec, the challenge is what makes each signed assertion
// unique and unreplayable — relying on a client-supplied "expectedChallenge"
// (the previous behavior) defeated the entire mechanism.
const CHALLENGE_TTL_SECONDS = 5 * 60;

type Transport = 'usb' | 'nfc' | 'ble' | 'internal' | 'hybrid';
const TRANSPORTS: readonly string[] = ['usb', 'nfc', 'ble', 'internal', 'hybrid'];

/** The transports the authenticator reported at registration, or none (= any). */
function transportsOf(stored: unknown): Transport[] | undefined {
  const list = Array.isArray(stored) ? stored.filter((t): t is Transport => typeof t === 'string' && TRANSPORTS.includes(t)) : [];
  return list.length > 0 ? list : undefined;
}
const REGISTRATION_KEY = (userId: string) => `webauthn:reg:${userId}`;
const AUTHENTICATION_KEY = (challenge: string) => `webauthn:auth:${challenge}`;

// simplewebauthn-server accepts 'none' | 'direct' | 'enterprise'.
// 'indirect' is in the WebAuthn spec but maps to 'direct' in practice;
// callers passing it via env get coerced to 'direct' below.
type AttestationConveyancePreference = 'none' | 'direct' | 'enterprise';

@Injectable()
export class PasskeyService {
  private rpName: string;
  private rpID: string;
  private origin: string;
  /**
   * Attestation policy controls how much the RP demands of the
   * authenticator's identity.
   *
   *   none       — Don't ask. Strongest privacy, weakest assurance.
   *   indirect   — Anonymized attestation (browser may proxy).
   *   direct     — Authenticator-issued statement (DEFAULT). Lets
   *                downstream code verify make/model against a CA
   *                allowlist if needed.
   *   enterprise — Vendor-specific extension; reserved for managed
   *                fleets.
   *
   * Override via env WEBAUTHN_ATTESTATION_TYPE.
   */
  private readonly attestationType: AttestationConveyancePreference;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly redis: RedisService,
  ) {
    this.rpName = this.configService.get<string>('RP_NAME', 'INITE Identity');
    this.rpID = this.configService.get<string>('RP_ID', 'localhost');
    this.origin = this.configService.get<string>('RP_ORIGIN', 'http://localhost:3000');
    const configured = (
      this.configService.get<string>('WEBAUTHN_ATTESTATION_TYPE', 'direct') ?? 'direct'
    ).toLowerCase();
    const normalised = configured === 'indirect' ? 'direct' : configured;
    this.attestationType = (
      (['none', 'direct', 'enterprise'] as readonly string[]).includes(normalised)
        ? normalised
        : 'direct'
    ) as AttestationConveyancePreference;
  }

  /**
   * Decode the server-signed challenge from a WebAuthn assertion's
   * clientDataJSON (base64url-encoded JSON). The library will also verify
   * this matches expectedChallenge, but we extract it first so we can look
   * up the server-issued challenge in Redis.
   */
  private extractChallengeFromResponse(
    response: { response: { clientDataJSON: string } },
  ): string {
    try {
      const json = Buffer.from(response.response.clientDataJSON, 'base64url').toString('utf-8');
      const parsed = JSON.parse(json) as { challenge?: string };
      if (typeof parsed.challenge !== 'string' || !parsed.challenge) {
        throw new Error('missing challenge');
      }
      return parsed.challenge;
    } catch {
      throw refusal(new BadRequestException('Malformed WebAuthn response'), 'challenge_failed');
    }
  }

  /**
   * Generate registration options for WebAuthn
   */
  async generateRegistrationOptions(
    userId: string,
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new BadRequestException('User not found');
    }

    const existingPasskeys = await this.prisma.passkey.findMany({
      where: { userId },
    });

    const options = await generateRegistrationOptions({
      rpName: this.rpName,
      rpID: this.rpID,
      userID: isoUint8Array.fromUTF8String(user.id),
      userName: user.email || user.did,
      userDisplayName: user.name || user.email || 'User',
      attestationType: this.attestationType,
      excludeCredentials: existingPasskeys.length > 0 ? existingPasskeys.map((passkey) => ({
        id: passkey.credentialId,
        type: 'public-key' as const,
        transports: transportsOf(passkey.transports),
      })) : undefined,
      // No authenticatorAttachment: 'platform' only ruled out security keys and
      // a phone scanned by QR, which the sign-in page offers. Resident keys are
      // required because sign-in is discoverable-only (see
      // generateAuthenticationOptions): a credential the authenticator does not
      // store could never be offered back.
      authenticatorSelection: {
        residentKey: 'required',
        // Said up front, as at registration.
      userVerification: 'required',
      },
    });

    await this.redis.set(
      REGISTRATION_KEY(userId),
      options.challenge,
      CHALLENGE_TTL_SECONDS,
    );

    return options;
  }

  /**
   * Verify registration response and save passkey.
   *
   * The expected challenge is read from Redis (where it was stored when
   * `generateRegistrationOptions` was called) — never from the client.
   */
  async verifyRegistrationResponse(
    userId: string,
    response: RegistrationResponseJSON,
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new BadRequestException('User not found');
    }

    const expectedChallenge = await this.redis.getDel(REGISTRATION_KEY(userId));
    if (!expectedChallenge) {
      throw new UnauthorizedException(
        'Registration challenge expired or not found — call options endpoint again',
      );
    }

    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      // Explicit, so the rule does not depend on a library default.
      requireUserVerification: true,
    });

    if (!verification.verified || !verification.registrationInfo) {
      throw new BadRequestException('Passkey registration verification failed');
    }

    const { credential } = verification.registrationInfo;

    const credentialIdToStore = typeof credential.id === 'string'
      ? credential.id
      : isoBase64URL.fromBuffer(credential.id);

    const publicKeyBase64 = Buffer.from(credential.publicKey).toString('base64');

    const passkey = await this.prisma.passkey.create({
      data: {
        userId,
        credentialId: credentialIdToStore,
        publicKey: publicKeyBase64,
        counter: credential.counter,
        transports: response.response.transports || [],
      },
    });

    return {
      verified: true,
      passkeyId: passkey.id,
    };
  }

  /**
   * Generate authentication options for WebAuthn
   */
  /**
   * Discoverable-credential sign-in only: no allowCredentials. Scoping the
   * challenge to an email returned that address's credential ids to whoever
   * asked, which answered "does this email have an account with a passkey".
   * The authenticator already knows which of its credentials belong to this
   * RP and offers them itself.
   */
  async generateAuthenticationOptions(): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const options = await generateAuthenticationOptions({
      rpID: this.rpID,
      // Said up front, as at registration.
      userVerification: 'required',
    });

    // Authentication is pre-identification — there's no userId to key the
    // challenge by. Use the challenge itself as the key; the verify path
    // extracts the challenge from the client's signed assertion and
    // atomically getDel's the matching key.
    await this.redis.set(
      AUTHENTICATION_KEY(options.challenge),
      '1',
      CHALLENGE_TTL_SECONDS,
    );

    return options;
  }

  /**
   * Verify authentication response.
   *
   * The challenge is extracted from the client's signed assertion
   * (clientDataJSON) and looked up in Redis. If it isn't present, the
   * challenge was never issued by this server, already consumed, or
   * expired — assertion is rejected. This is what makes WebAuthn
   * assertions unreplayable.
   */
  async verifyAuthenticationResponse(
    response: AuthenticationResponseJSON,
  ) {
    const expectedChallenge = this.extractChallengeFromResponse(response);
    const stored = await this.redis.getDel(AUTHENTICATION_KEY(expectedChallenge));
    if (!stored) {
      throw refusal(
        new UnauthorizedException('Authentication challenge expired, already used, or never issued'),
        'challenge_failed',
        'challenge_expired',
      );
    }

    const credentialIdBase64Url = response.id;

    // Primary lookup - direct match with stored base64url
    let passkey = await this.prisma.passkey.findUnique({
      where: { credentialId: credentialIdBase64Url },
      include: { user: true },
    });

    // Fallback: try base64 format (for old passkeys stored before fix)
    if (!passkey) {
      const credentialIdBase64 = credentialIdBase64Url
        .replace(/-/g, '+')
        .replace(/_/g, '/')
        + '='.repeat((4 - credentialIdBase64Url.length % 4) % 4);

      passkey = await this.prisma.passkey.findUnique({
        where: { credentialId: credentialIdBase64 },
        include: { user: true },
      });
    }

    if (!passkey) {
      throw refusal(new BadRequestException('Passkey not found. You may need to register a new passkey for this account.'), 'challenge_failed', 'unknown_credential');
    }
    // A passkey of a disabled account opens nothing (account-state.ts).
    assertAccountActive(passkey.user);

    const publicKeyBuffer = Buffer.from(passkey.publicKey, 'base64');

    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      requireUserVerification: true,
      credential: {
        id: passkey.credentialId,
        publicKey: new Uint8Array(publicKeyBuffer),
        counter: passkey.counter,
      },
    });

    if (!verification.verified) {
      throw refusal(new BadRequestException('Passkey authentication verification failed'), 'challenge_failed');
    }

    const newCounter = verification.authenticationInfo.newCounter;
    if (newCounter > 0 && newCounter <= passkey.counter) {
      throw refusal(
        new BadRequestException('Authenticator counter did not increase — possible cloned device detected'),
        'challenge_failed',
      );
    }

    await this.prisma.passkey.update({
      where: { id: passkey.id },
      data: { counter: newCounter, lastUsedAt: new Date() },
    });

    return {
      verified: true,
      user: passkey.user,
      /** Biometric or PIN at the authenticator, not only a touch. */
      userVerified: verification.authenticationInfo.userVerified,
    };
  }

  /**
   * Get user's passkeys
   */
  async getUserPasskeys(userId: string) {
    return await this.prisma.passkey.findMany({
      where: { userId },
      select: { id: true, deviceType: true, deviceName: true, createdAt: true, lastUsedAt: true },
    });
  }

  /**
   * Delete passkey
   */
  async deletePasskey(userId: string, passkeyId: string) {
    const passkey = await this.prisma.passkey.findFirst({
      where: { id: passkeyId, userId },
    });

    if (!passkey) {
      throw new BadRequestException('Passkey not found');
    }

    await this.prisma.passkey.delete({ where: { id: passkeyId } });
  }
}
