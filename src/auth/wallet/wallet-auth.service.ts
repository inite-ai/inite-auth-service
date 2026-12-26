import {
  Injectable,
  Optional,
  ForbiddenException,
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { User } from '@prisma/client';
import * as crypto from 'crypto';
import { ethers } from 'ethers';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis.service';
import { IdentityService } from '../../identity/identity.service';
import { LoggerService } from '../../common/logger.service';
import { EvmSignatureService, chainNamedIn } from '../../common/evm-signature.service';
import { SettingsService } from '../../common/settings/settings.service';
import { assertAccountActive } from '../../account/account-state';
import { SignupPolicyService, type CreationChallenge } from '../../common/signup/signup-policy.service';
import { logAccountCreated } from '../../common/signup/account-created';
import { refusal } from '../../common/problem/refusal';
import { noteAttempt } from '../../security-events/attempt';
import { siteHost, siteOrigin } from '../../common/site-host';

const NONCE_TTL_SECONDS = 300; // 5 minutes
const WALLET_SIGNUP_ENABLED = 'WALLET_SIGNUP_ENABLED';

/** A wallet with no account, while wallet sign-up is off: nothing is created. */
const walletSignupDisabled = (): ForbiddenException =>
  refusal(
    new ForbiddenException({
      message:
        'No account is linked to this wallet, and new accounts cannot be created by wallet sign-in. ' +
        'Sign in another way and link the wallet in your account.',
      error: 'signup_disabled',
      statusCode: 403,
    }),
    'signup_disabled',
  );
const NONCE_PREFIX = 'siwe:login:';
const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/;

interface IssuedChallenge {
  address: string;
  messageHash: string;
}

const sha256 = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

function sameHash(a: string, b: string): boolean {
  return a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** A challenge stored before the text was bound (a bare address) is not honoured. */
function parseChallenge(raw: string | null): IssuedChallenge | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<IssuedChallenge> | null;
    return typeof parsed?.address === 'string' && typeof parsed.messageHash === 'string'
      ? { address: parsed.address, messageHash: parsed.messageHash }
      : null;
  } catch {
    return null;
  }
}

/**
 * Sign-In With Ethereum (EIP-4361) LOGIN factor — unauthenticated.
 *
 * SECURITY: this is an auth boundary. The identity is the address the
 * challenge was issued for, and only once the signature is proven to be that
 * address's: recovered from an ordinary key, or confirmed by the contract when
 * the wallet is one (EvmSignatureService). The challenge nonce is single-use
 * (atomic getDel) and TTL-bound, so a captured signature cannot be replayed.
 */
@Injectable()
export class WalletAuthService {
  private readonly logger = new LoggerService();

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly redis: RedisService,
    private readonly identityService: IdentityService,
    private readonly signatures: EvmSignatureService,
    private readonly settings: SettingsService,
    // Optional: unit fixtures build this service with six arguments, and
    // without it the limits are not counted. The switch needs settings alone.
    @Optional() private readonly signupPolicy?: SignupPolicyService,
  ) {
    this.logger.setContext('WalletAuthService');
  }

  /** What the browser needs to offer wallets. Nothing here is secret. */
  browserConfig(): { walletConnectProjectId: string | null; tonLinkingEnabled: boolean } {
    return {
      walletConnectProjectId:
        this.settings.value('WALLETCONNECT_PROJECT_ID') || null,
      // The account page offers TON, and loads its SDK, only when this is on.
      tonLinkingEnabled: this.settings.flag('TON_WALLET_LINKING_ENABLED'),
    };
  }

  /** Issue a single-use EIP-4361 sign-in challenge for an EVM address. */
  async createSiweChallenge(
    address: string,
  ): Promise<{ message: string; nonce: string }> {
    if (!EVM_ADDRESS.test(address)) {
      throw refusal(new BadRequestException('Invalid Ethereum address'), 'validation_failed');
    }
    const nonce = crypto.randomBytes(16).toString('hex');
    // EIP-4361 wants the address in its checksum form (EIP-55). A wallet
    // reads a text that follows the format as a sign-in request and compares
    // its domain with the site that asked; with the address as browsers hand
    // it over (lowercase) the text is only prose to the wallet.
    const message = this.buildLoginMessage(
      ethers.getAddress(address.toLowerCase()),
      nonce,
      await this.signatures.chainId(),
    );
    // The nonce is bound to the address AND to the exact text issued: domain,
    // URI, chain, nonce and issue time are all part of what must come back.
    const issued: IssuedChallenge = { address: address.toLowerCase(), messageHash: sha256(message) };
    await this.redis.set(NONCE_PREFIX + nonce, JSON.stringify(issued), NONCE_TTL_SECONDS);
    return { message, nonce };
  }

  /**
   * Verify a signed challenge and resolve (or JIT-create) the wallet's user.
   * `creation` is what the request brought for the challenge a new account
   * needs; it is looked at only after the signature is proven and no account
   * holds the wallet.
   */
  async verifySiweLogin(
    message: string,
    signature: string,
    creation?: CreationChallenge,
  ): Promise<{ user: User; isNewUser: boolean }> {
    const nonce = message.match(/Nonce: (\S+)/)?.[1];
    if (!nonce) throw refusal(new BadRequestException('Missing nonce'), 'validation_failed');

    // Atomic read+delete → the nonce can only be redeemed once (replay guard).
    const raw = await this.redis.getDel(NONCE_PREFIX + nonce);
    const issued = parseChallenge(raw);
    if (!issued) {
      throw refusal(new UnauthorizedException('Challenge expired or already used'), 'proof_failed', 'challenge_expired');
    }
    // Only the text this server issued under the nonce signs in. A text that
    // merely begins with our host name, or names another domain, URI or
    // chain around a real nonce, was shown to the wallet by somebody else.
    if (!sameHash(issued.messageHash, sha256(message))) {
      throw refusal(new UnauthorizedException('Message mismatch'), 'proof_failed');
    }
    const boundAddr = issued.address;
    noteAttempt({ wallet: boundAddr });
    if (!(await this.signatures.signedBy(boundAddr, message, signature))) {
      throw refusal(new UnauthorizedException('Invalid signature'), 'proof_failed');
    }

    return this.resolveOrCreateWalletUser(boundAddr, { message, signature }, creation);
  }

  /** Build the EIP-4361 sign-IN message (distinct from wallet linking). */
  private buildLoginMessage(address: string, nonce: string, chainId: number): string {
    // The page's own host, not the passkey RP ID (common/site-host.ts).
    const read = (key: string): string | undefined => this.config.get<string>(key);
    const domain = siteHost(read);
    const uri = siteOrigin(read);
    const issuedAt = new Date().toISOString();
    return `${domain} wants you to sign in with your Ethereum account:
${address}

Sign in to your INITE identity.

URI: ${uri}
Version: 1
Chain ID: ${chainId}
Nonce: ${nonce}
Issued At: ${issuedAt}`;
  }

  /**
   * Find the user owning this wallet, or JIT-create a wallet-only identity.
   * Addresses are stored and looked up lowercased.
   */
  private async resolveOrCreateWalletUser(
    recovered: string,
    proof: { message: string; signature: string },
    creation?: CreationChallenge,
  ): Promise<{ user: User; isNewUser: boolean }> {
    // Store + look up lowercased to match the existing wallet-linking path
    // (identity.linkWallet uses address.toLowerCase()). The Wallet.address
    // column is @unique, so a casing mismatch would miss an already-linked
    // wallet and mint a duplicate identity.
    const address = recovered.toLowerCase();
    const existing = await this.prisma.wallet.findUnique({
      where: { address },
      include: { user: true },
    });
    if (existing) {
      noteAttempt({ userId: existing.userId });
      // A wallet of a disabled account signs nobody in (account-state.ts).
      assertAccountActive(existing.user);
      return { user: existing.user, isNewUser: false };
    }

    // Nobody holds this wallet: whether it gets an account is the operator's
    // choice (WALLET_SIGNUP_ENABLED), refused before anything is written.
    // A new account answers the challenge when one is on, and counts against
    // the sign-up limits and the ceiling for accounts without an address.
    if (!this.settings.flag(WALLET_SIGNUP_ENABLED)) throw walletSignupDisabled();
    await this.signupPolicy?.admitWithoutEmail('wallet', creation);
    const user = await this.identityService.createIdentity();
    try {
      await this.prisma.wallet.create({
        data: {
          userId: user.id,
          address,
          // The chain the signed text named, which is the one this server wrote.
          chain: chainNamedIn(proof.message),
          signature: proof.signature,
          message: proof.message,
        },
      });
    } catch (error: unknown) {
      if ((error as { code?: unknown })?.code !== 'P2002') throw error;
      return this.signInToAccountMadeMeanwhile(address, user.id);
    }
    logAccountCreated({ door: 'wallet', userId: user.id, contactProven: false });
    return { user, isNewUser: true };
  }

  /**
   * Two sign-ins of one new wallet at the same moment: the address is unique,
   * so one of them finds it taken after making an account. That account has
   * nothing to sign in with and is removed; the person gets the account that
   * holds the wallet.
   */
  private async signInToAccountMadeMeanwhile(
    address: string,
    emptyUserId: string,
  ): Promise<{ user: User; isNewUser: boolean }> {
    await this.prisma.user.delete({ where: { id: emptyUserId } });
    const holder = await this.prisma.wallet.findUnique({
      where: { address },
      include: { user: true },
    });
    if (!holder) {
      throw refusal(new UnauthorizedException('Challenge expired or already used'), 'proof_failed', 'challenge_expired');
    }
    noteAttempt({ userId: holder.userId });
    assertAccountActive(holder.user);
    return { user: holder.user, isNewUser: false };
  }
}
