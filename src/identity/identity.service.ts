import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { User, Wallet, Passkey } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DidService, DidDocument } from './did.service';
import { hasWayInWithout, lastWayIn } from '../account/ways-in';
import { ethers } from 'ethers';
import { refusal } from '../common/problem/refusal';
import { siteHost, siteOrigin } from '../common/site-host';
import { requestContext } from '../common/request-context';
import { addressTakenError, emailTaken, findUserByEmail, normaliseEmail } from '../common/email-identity';

const walletLinkedElsewhere = (): ConflictException =>
  refusal(new ConflictException('Wallet is already linked to another identity'), 'conflict');

@Injectable()
export class IdentityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly didService: DidService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Create a new identity with DID.
   *
   * SECURITY: the DID private key is intentionally NOT persisted. The
   * server never signs anything on behalf of the user with this key
   * (credential issuance uses ISSUER_PRIVATE_KEY from env, not the user's
   * key — see issueCredential). Storing user privkeys plaintext in JSONB
   * was a critical data-leak liability with no upside. If client-side
   * signing is ever needed, generate the keypair in the browser/wallet
   * and only send the public key here.
   */
  async createIdentity(rawEmail?: string, name?: string): Promise<User> {
    // Stored in lower case, and refused as the unique index refuses a second
    // row when an account already has the address in another case.
    const email = rawEmail === undefined ? undefined : normaliseEmail(rawEmail);
    if (email && (await emailTaken(this.prisma, email))) throw addressTakenError();
    const { did, publicKey } = await this.didService.generateDid();

    return await this.prisma.user.create({
      data: {
        did,
        email,
        name,
        emailVerified: false,
        // Every door opens an account here, so here is where its language is
        // taken: the one the person was reading when they signed up. Null
        // when the request names none (a SCIM directory, a script).
        locale: requestContext.getLocale(),
        metadata: {
          didPublicKey: publicKey,
        },
      },
    });
  }

  /**
   * Get user identity by DID
   */
  async getIdentityByDid(did: string): Promise<User> {
    const user = await this.prisma.user.findUnique({ where: { did } });
    if (!user) {
      throw new NotFoundException('Identity not found');
    }
    return user;
  }

  /**
   * Get user identity by email
   */
  async getIdentityByEmail(email: string): Promise<User | null> {
    return await findUserByEmail(this.prisma, email);
  }

  /**
   * Get user identity by ID
   */
  async getIdentityById(id: string): Promise<User & { wallets?: Wallet[]; passkeys?: Passkey[] }> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: { wallets: true, passkeys: true },
    });
    if (!user) {
      throw new NotFoundException('Identity not found');
    }
    return user;
  }

  /**
   * Store a wallet whose ownership has already been proven.
   *
   * Shared by EvmWalletLinkService and TonWalletService, so the
   * one-address-one-identity rule is enforced in a single place.
   */
  async persistWallet(input: {
    userId: string;
    address: string;
    chain: string;
    message: string;
    signature: string;
  }): Promise<Wallet> {
    const existingWallet = await this.prisma.wallet.findUnique({
      where: { address: input.address },
    });

    if (existingWallet) {
      if (existingWallet.userId === input.userId) {
        return existingWallet;
      }
      throw walletLinkedElsewhere();
    }

    return await this.prisma.wallet.create({ data: { ...input } }).catch((error: unknown) => {
      // The address is unique: somebody linked it between the look and the write.
      if ((error as { code?: unknown })?.code === 'P2002') throw walletLinkedElsewhere();
      throw error;
    });
  }

  /**
   * Unlink wallet from identity
   */
  async unlinkWallet(userId: string, walletId: string): Promise<void> {
    const wallet = await this.prisma.wallet.findFirst({
      where: { id: walletId, userId },
    });

    if (!wallet) {
      throw new NotFoundException('Wallet not found or not owned by user');
    }

    // Refused when nothing else would let the account in afterwards (account/ways-in.ts).
    if (!(await hasWayInWithout(this.prisma, userId, { wallets: 1 }))) throw lastWayIn('This wallet');

    await this.prisma.wallet.delete({ where: { id: walletId } });
  }

  /**
   * Get all wallets for a user
   */
  async getWallets(userId: string): Promise<Wallet[]> {
    return await this.prisma.wallet.findMany({ where: { userId } });
  }

  /**
   * Get DID document for user
   */
  async getDidDocument(userId: string): Promise<DidDocument> {
    const user = await this.getIdentityById(userId);
    return await this.didService.resolveDidDocument(user.did);
  }

  /**
   * The EIP-4361 message a wallet signs to be linked. It follows the format
   * to the letter (checksum address, one-line statement, Version, Chain ID),
   * so a wallet reads it as a sign-in request and compares its domain with
   * the site that asked. The account is named in the statement: the format
   * has no field for it.
   */
  generateSiweMessage(
    address: string,
    did: string,
    { nonce, chainId }: { nonce: string; chainId: number },
  ): string {
    const read = (key: string): string | undefined => this.configService.get<string>(key);
    const issuedAt = new Date().toISOString();

    return `${siteHost(read)} wants you to sign in with your Ethereum account:
${ethers.getAddress(address.toLowerCase())}

Link this wallet to your INITE identity ${did}

URI: ${siteOrigin(read)}
Version: 1
Chain ID: ${chainId}
Nonce: ${nonce}
Issued At: ${issuedAt}`;
  }

  /**
   * Generate TON proof message for wallet linking
   */
}
