import { Injectable, BadRequestException } from '@nestjs/common';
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
import { LoggerService } from '../common/logger.service';
import { passkeyLabel } from './passkey-label';
import {
  lastSignInMethod,
  passkeyAlreadyRegistered,
  passkeyAuthenticationFailed,
  passkeyChallengeExpired,
  passkeyCounterRegressed,
  passkeyMalformed,
  passkeyNotFound,
  passkeyRegistrationFailed,
  passkeyUnknown,
} from './passkey-errors';

// WebAuthn challenge replay protection: server-issued challenges are stored
// in Redis with a 5-minute TTL and consumed atomically (getDel) on verify.
// Per WebAuthn spec, the challenge is what makes each signed assertion
// unique and unreplayable — relying on a client-supplied "expectedChallenge"
// (the previous behavior) defeated the entire mechanism.
const CHALLENGE_TTL_SECONDS = 5 * 60;
// How long the browser keeps the ceremony open. The library's default is one
// minute, which a phone scanned by QR code or a security key with a PIN often
// does not finish in; the browser then ends the ceremony with the same error
// as a cancel. As long as the challenge lives (WebAuthn L3 §15.1 recommends
// five minutes with user verification).
const CEREMONY_TIMEOUT_MS = CHALLENGE_TTL_SECONDS * 1000;

/** Rows written long ago hold the credential id in base64; everything since, and every browser, in base64url. */
const toBase64Url = (id: string): string =>
  id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const toBase64 = (id: string): string =>
  id.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (id.length % 4)) % 4);

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message.slice(0, 200) : 'unknown';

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
   *   none       — Don't ask (DEFAULT). Nothing here reads the statement:
   *                no allowlist of makes, no AAGUID kept. Asking for one
   *                only adds a consent prompt in some browsers and a
   *                statement format that has to verify before a passkey
   *                that is otherwise fine can be saved.
   *   indirect   — Anonymized attestation (browser may proxy).
   *   direct     — Authenticator-issued statement. Lets downstream code
   *                verify make/model against a CA allowlist if needed.
   *   enterprise — Vendor-specific extension; reserved for managed
   *                fleets.
   *
   * Override via env WEBAUTHN_ATTESTATION_TYPE.
   */
  private readonly attestationType: AttestationConveyancePreference;
  private readonly logger = new LoggerService();

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly redis: RedisService,
  ) {
    this.rpName = this.configService.get<string>('RP_NAME', 'INITE Identity');
    this.rpID = this.configService.get<string>('RP_ID', 'localhost');
    this.origin = this.configService.get<string>('RP_ORIGIN', 'http://localhost:3000');
    const configured = (
      this.configService.get<string>('WEBAUTHN_ATTESTATION_TYPE', 'none') ?? 'none'
    ).toLowerCase();
    const normalised = configured === 'indirect' ? 'direct' : configured;
    this.attestationType = (
      (['none', 'direct', 'enterprise'] as readonly string[]).includes(normalised)
        ? normalised
        : 'none'
    ) as AttestationConveyancePreference;
    this.logger.setContext('PasskeyService');
  }

  /**
   * Decode the server-signed challenge from a WebAuthn assertion's
   * clientDataJSON (base64url-encoded JSON). The library will also verify
   * this matches expectedChallenge, but we extract it first so we can look
   * up the server-issued challenge in Redis.
   */
  private extractChallengeFromResponse(
    response: { response?: { clientDataJSON?: unknown } },
  ): string {
    try {
      const encoded = response.response?.clientDataJSON;
      if (typeof encoded !== 'string') throw new Error('missing clientDataJSON');
      const json = Buffer.from(encoded, 'base64url').toString('utf-8');
      const parsed = JSON.parse(json) as { challenge?: string };
      if (typeof parsed.challenge !== 'string' || !parsed.challenge) {
        throw new Error('missing challenge');
      }
      return parsed.challenge;
    } catch {
      throw passkeyMalformed();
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
      timeout: CEREMONY_TIMEOUT_MS,
      // The library refuses an id that is not base64url, so one row in the
      // old encoding would keep its account from ever adding a passkey.
      excludeCredentials: existingPasskeys
        .map((passkey) => ({
          id: toBase64Url(passkey.credentialId),
          type: 'public-key' as const,
          transports: transportsOf(passkey.transports),
        }))
        .filter((credential) => isoBase64URL.isBase64URL(credential.id)),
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
    about: { userAgent?: string | null } = {},
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new BadRequestException('User not found');
    }

    const expectedChallenge = await this.redis.getDel(REGISTRATION_KEY(userId));
    if (!expectedChallenge) throw passkeyChallengeExpired();

    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      // Explicit, so the rule does not depend on a library default.
      requireUserVerification: true,
    }).catch((error: unknown) => {
      // The library throws on every check it fails. The reason names the
      // check, not the person; it is logged and not sent back.
      this.logger.auth('Passkey registration refused', { userId, reason: reasonOf(error) });
      throw passkeyRegistrationFailed();
    });

    if (!verification.verified || !verification.registrationInfo) {
      throw passkeyRegistrationFailed();
    }

    const { credential, credentialDeviceType } = verification.registrationInfo;

    const credentialIdToStore = typeof credential.id === 'string'
      ? credential.id
      : isoBase64URL.fromBuffer(credential.id);

    const publicKeyBase64 = Buffer.from(credential.publicKey).toString('base64');

    // One stamp for both: `lastUsedAt` says "never used" by being `createdAt`.
    const now = new Date();
    const passkey = await this.prisma.passkey
      .create({
        data: {
          userId,
          credentialId: credentialIdToStore,
          publicKey: publicKeyBase64,
          counter: credential.counter,
          transports: response.response.transports || [],
          // `multiDevice`: a synced passkey (iCloud Keychain, a password
          // manager). `singleDevice`: it lives on one authenticator.
          deviceType: credentialDeviceType,
          deviceName: passkeyLabel(about.userAgent),
          createdAt: now,
          lastUsedAt: now,
        },
      })
      .catch((error: unknown) => {
        // The credential id is unique: the same authenticator answering twice.
        if ((error as { code?: unknown })?.code === 'P2002') throw passkeyAlreadyRegistered();
        throw error;
      });

    return {
      verified: true,
      passkeyId: passkey.id,
    };
  }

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
      timeout: CEREMONY_TIMEOUT_MS,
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

  /** The stored passkey an assertion names, in either encoding of its id. */
  private async findByCredentialId(credentialId: unknown) {
    if (typeof credentialId !== 'string' || !credentialId) throw passkeyMalformed();
    const passkey = await this.prisma.passkey.findUnique({
      where: { credentialId },
      include: { user: true },
    });
    if (passkey) return passkey;
    // Fallback: base64 (rows stored before the id was kept in base64url).
    return this.prisma.passkey.findUnique({
      where: { credentialId: toBase64(credentialId) },
      include: { user: true },
    });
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
    if (!stored) throw passkeyChallengeExpired();

    const passkey = await this.findByCredentialId(response.id);
    if (!passkey) throw passkeyUnknown();
    // A passkey of a disabled account opens nothing (account-state.ts).
    assertAccountActive(passkey.user);

    // The authenticator states whose credential it used (the user handle set
    // at registration). It has to be the account the credential is stored
    // under (WebAuthn §7.2 step 6).
    const userHandle = response.response?.userHandle;
    if (userHandle && Buffer.from(userHandle, 'base64url').toString('utf-8') !== passkey.userId) {
      this.logger.auth('Passkey sign-in refused', { userId: passkey.userId, reason: 'user handle mismatch' });
      throw passkeyAuthenticationFailed();
    }

    const publicKeyBuffer = Buffer.from(passkey.publicKey, 'base64');

    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      requireUserVerification: true,
      credential: {
        id: toBase64Url(passkey.credentialId),
        publicKey: new Uint8Array(publicKeyBuffer),
        counter: passkey.counter,
      },
    }).catch((error: unknown) => {
      const reason = reasonOf(error);
      this.logger.auth('Passkey sign-in refused', { userId: passkey.userId, reason });
      // A signature counter that went backwards: a copy of the authenticator
      // may be in use. Refused, and said apart from a bad signature.
      throw /counter/i.test(reason) ? passkeyCounterRegressed() : passkeyAuthenticationFailed();
    });

    if (!verification.verified) throw passkeyAuthenticationFailed();

    const newCounter = verification.authenticationInfo.newCounter;
    if (newCounter > 0 && newCounter <= passkey.counter) throw passkeyCounterRegressed();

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
   * The account's passkeys as its owner tells them apart: where each was
   * made, whether it is synced, when it was added and last used.
   */
  async getUserPasskeys(userId: string) {
    const rows = await this.prisma.passkey.findMany({
      where: { userId },
      select: { id: true, deviceType: true, deviceName: true, createdAt: true, lastUsedAt: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.deviceName,
      deviceName: row.deviceName,
      deviceType: row.deviceType,
      synced: row.deviceType === 'multiDevice' ? true : row.deviceType === 'singleDevice' ? false : null,
      createdAt: row.createdAt,
      // Registration writes one stamp to both columns, so a passkey nobody
      // has signed in with has no "last used". (A row from before that got
      // the two a moment apart and shows its creation time, as it always did.)
      lastUsedAt: row.lastUsedAt.getTime() === row.createdAt.getTime() ? null : row.lastUsedAt,
    }));
  }

  /**
   * Delete passkey.
   *
   * Refused when nothing else would let the account in afterwards: no other
   * passkey, no address a code or link could be mailed to, no password, no
   * linked wallet and no linked identity. Such an account could not be
   * reached again by anyone, its owner included.
   */
  async deletePasskey(userId: string, passkeyId: string) {
    const passkey = await this.prisma.passkey.findFirst({
      where: { id: passkeyId, userId },
    });

    if (!passkey) throw passkeyNotFound();

    if (!(await this.hasAnotherWayIn(userId))) throw lastSignInMethod();

    await this.prisma.passkey.delete({ where: { id: passkeyId } });
  }

  /** Whether the account can be reached without the one passkey about to go. */
  private async hasAnotherWayIn(userId: string): Promise<boolean> {
    const owner = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        passwordHash: true,
        _count: { select: { passkeys: true, wallets: true, oauthIdentities: true } },
      },
    });
    if (!owner) return false;
    if (owner.email || owner.passwordHash) return true;
    const { passkeys, wallets, oauthIdentities } = owner._count;
    return passkeys > 1 || wallets > 0 || oauthIdentities > 0;
  }
}
