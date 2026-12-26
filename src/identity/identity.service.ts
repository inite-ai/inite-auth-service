import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { User, Wallet, Passkey } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DidService, DidDocument } from './did.service';
import { hasWayInWithout, lastWayIn } from '../account/ways-in';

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
  async createIdentity(email?: string, name?: string): Promise<User> {
    const { did, publicKey } = await this.didService.generateDid();

    return await this.prisma.user.create({
      data: {
        did,
        email,
        name,
        emailVerified: false,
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
    return await this.prisma.user.findUnique({ where: { email } });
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
      throw new BadRequestException('Wallet is already linked to another identity');
    }

    return await this.prisma.wallet.create({ data: { ...input } });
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
   * Generate SIWE message for wallet linking
   */
  generateSiweMessage(
    address: string,
    did: string,
    nonce: string,
  ): string {
    const domain = this.configService.get<string>('RP_ID', 'localhost');
    const uri = this.configService.get<string>('RP_ORIGIN', 'http://localhost:3000');
    const issuedAt = new Date().toISOString();

    return `${domain} wants you to sign in with your Ethereum account:
${address}

Link this wallet to your INITE identity.

DID: ${did}
URI: ${uri}
Nonce: ${nonce}
Issued At: ${issuedAt}`;
  }

  /**
   * Generate TON proof message for wallet linking
   */
}
