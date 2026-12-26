import { BadRequestException, Injectable } from '@nestjs/common';
import { Wallet } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { RedisService } from '../common/redis.service';
import { EvmSignatureService, chainNamedIn } from '../common/evm-signature.service';
import { IdentityService } from './identity.service';

const CHALLENGE_TTL_SECONDS = 300;
const CHALLENGE_KEY = (nonce: string) => `siwe:link:${nonce}`;
const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/;

export interface LinkEvmWalletInput {
  userId: string;
  address: string;
  message: string;
  signature: string;
}

/**
 * Linking an EVM wallet to an account: the wallet signs a message this
 * server wrote, for this account, once.
 *
 * A signature alone proves that the address signed some text at some time.
 * Linking used to accept exactly that: any message, any age, nothing naming
 * the account. A text the address had signed anywhere else was enough to
 * attach it to another account. So the message is minted here with a nonce,
 * remembered with the account and the address it was made for, and consumed
 * on the first attempt. The link is accepted only for that very text, signed
 * by that address, asked for by that account, within five minutes.
 *
 * The chain stored with the wallet is the one the text names (CAIP-2,
 * `eip155:<id>`): the chain a contract wallet is asked on. A key signs the
 * same on every chain, so the network a browser wallet happens to be switched
 * to says nothing about the address and is not recorded.
 *
 * Same shape as the TON path (ton-wallet.service.ts) and the wallet sign-in
 * (auth/wallet/wallet-auth.service.ts).
 */
@Injectable()
export class EvmWalletLinkService {
  constructor(
    private readonly redis: RedisService,
    private readonly identityService: IdentityService,
    private readonly signatures: EvmSignatureService,
  ) {}

  /** The text to sign. The nonce is ours: one a client sends is not used. */
  async issueMessage(
    userId: string,
    address: string,
  ): Promise<{ message: string; expiresInSeconds: number }> {
    if (!EVM_ADDRESS.test(address)) {
      throw new BadRequestException('Invalid Ethereum address');
    }
    const user = await this.identityService.getIdentityById(userId);
    const nonce = randomBytes(16).toString('hex');
    const message = this.identityService.generateSiweMessage(
      address,
      user.did,
      { nonce, chainId: await this.signatures.chainId() },
    );
    await this.redis.set(
      CHALLENGE_KEY(nonce),
      binding(userId, address, message),
      CHALLENGE_TTL_SECONDS,
    );
    return { message, expiresInSeconds: CHALLENGE_TTL_SECONDS };
  }

  /**
   * The challenge is taken before anything is checked, so one issued message
   * buys one attempt, successful or not.
   */
  async link(input: LinkEvmWalletInput): Promise<Wallet> {
    await this.identityService.getIdentityById(input.userId);

    const nonce = /^Nonce: ([0-9a-f]{32})$/m.exec(input.message)?.[1];
    const issued = nonce ? await this.redis.getDel(CHALLENGE_KEY(nonce)) : null;
    if (!issued) {
      throw new BadRequestException(
        'No pending wallet link request — start over',
      );
    }
    if (issued !== binding(input.userId, input.address, input.message)) {
      throw new BadRequestException(
        'This message was not issued for this account and address',
      );
    }

    // An ordinary key, or a contract wallet asked on its chain.
    if (
      !(await this.signatures.signedBy(
        input.address,
        input.message,
        input.signature,
      ))
    ) {
      throw new BadRequestException('Invalid wallet signature');
    }

    return this.identityService.persistWallet({
      userId: input.userId,
      address: input.address.toLowerCase(),
      // What the signed text named, not what the client says its wallet is on.
      chain: chainNamedIn(input.message),
      message: input.message,
      signature: input.signature,
    });
  }
}

/** What a challenge is tied to: the account, the address and the exact text. */
function binding(userId: string, address: string, message: string): string {
  const digest = createHash('sha256').update(message).digest('hex');
  return `${userId}:${address.toLowerCase()}:${digest}`;
}
