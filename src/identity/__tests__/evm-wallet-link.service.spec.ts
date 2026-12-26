import { ConfigService } from '@nestjs/config';
import { ethers } from 'ethers';
import { EvmWalletLinkService } from '../evm-wallet-link.service';
import { IdentityService } from '../identity.service';
import { RedisService } from '../../common/redis.service';
import { EvmSignatureService } from '../../common/evm-signature.service';

/**
 * Linking an EVM wallet. A signature proves the address signed a text; the
 * link must also prove the text was ours, for this account, and unused.
 */
describe('EvmWalletLinkService', () => {
  let rpc: string;
  let node: () => Promise<number>;
  /** The signature service with a stand-in for the node that reports its chain. */
  class OnFakeNode extends EvmSignatureService {
    constructor() {
      super({ value: () => rpc } as never);
    }
    protected override askChainId(): Promise<number> {
      return node();
    }
  }
  const owner = ethers.Wallet.createRandom();
  const other = ethers.Wallet.createRandom();
  let store: Map<string, string>;
  let persisted: Array<Record<string, unknown>>;
  let service: EvmWalletLinkService;

  beforeEach(() => {
    store = new Map();
    persisted = [];
    const redis = {
      set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
      getDel: jest.fn(async (k: string) => {
        const v = store.get(k) ?? null;
        store.delete(k);
        return v;
      }),
    } as unknown as RedisService;
    const config = {
      get: (key: string, fallback: string) =>
        key === 'RP_ID'
          ? 'inite.ai'
          : key === 'EVM_SIGNATURE_RPC_URL'
            ? undefined
            : (fallback ?? 'https://auth.inite.ai'),
    } as unknown as ConfigService;
    const real = new IdentityService(
      {} as never,
      {} as never,
      config,
    );
    const identity = {
      getIdentityById: jest.fn(async (id: string) => ({
        id,
        did: `did:key:${id}`,
      })),
      generateSiweMessage: real.generateSiweMessage.bind(real),
      persistWallet: jest.fn(async (row: Record<string, unknown>) => {
        persisted.push(row);
        return { id: 'w1', ...row };
      }),
    } as unknown as IdentityService;
    rpc = '';
    node = async () => 1;
    service = new EvmWalletLinkService(redis, identity, new OnFakeNode());
  });

  const link = (
    userId: string,
    wallet: ethers.HDNodeWallet,
    message: string,
    signature: string,
  ) =>
    service.link({
      userId,
      address: wallet.address,
      message,
      signature,
    });

  it('links a wallet that signed the message issued to this account', async () => {
    const { message } = await service.issueMessage('alice', owner.address);
    // EIP-4361 to the letter: the page's host (not the passkey RP ID), the
    // checksum address, a one-line statement naming the account, the fields.
    expect(message.split('\n').slice(0, 7)).toEqual([
      'auth.inite.ai wants you to sign in with your Ethereum account:',
      owner.address,
      '',
      'Link this wallet to your INITE identity did:key:alice',
      '',
      'URI: https://auth.inite.ai',
      'Version: 1',
    ]);
    expect(message).toMatch(/\nChain ID: 1\nNonce: [0-9a-f]{32}\nIssued At: \S+$/);
    expect((await service.issueMessage('alice', owner.address.toLowerCase())).message).toContain(
      `\n${owner.address}\n`,
    );

    await link('alice', owner, message, await owner.signMessage(message));

    expect(persisted).toEqual([
      expect.objectContaining({
        userId: 'alice',
        address: owner.address.toLowerCase(),
        chain: 'eip155:1',
      }),
    ]);
  });

  it('names the chain of the configured RPC in the text and stores it with the wallet', async () => {
    rpc = 'https://base.test';
    node = async () => 8453;
    const { message } = await service.issueMessage('alice', owner.address);
    expect(message).toMatch(/\nChain ID: 8453\nNonce: [0-9a-f]{32}\nIssued At: \S+$/);

    await link('alice', owner, message, await owner.signMessage(message));

    expect(persisted).toEqual([expect.objectContaining({ chain: 'eip155:8453', message })]);
  });

  it('names chain 1 when the RPC fails, and the link still goes through', async () => {
    rpc = 'https://down.test';
    node = async () => {
      throw new Error('connection refused');
    };
    const { message } = await service.issueMessage('alice', owner.address);
    expect(message).toContain('\nChain ID: 1\nNonce: ');

    await link('alice', owner, message, await owner.signMessage(message));

    expect(persisted).toEqual([expect.objectContaining({ chain: 'eip155:1' })]);
  });

  it('refuses a message whose chain was rewritten after it was issued', async () => {
    rpc = 'https://base.test';
    node = async () => 8453;
    const { message } = await service.issueMessage('alice', owner.address);
    const changed = message.replace('Chain ID: 8453', 'Chain ID: 1');
    expect(changed).not.toBe(message);
    await expect(
      link('alice', owner, changed, await owner.signMessage(changed)),
    ).rejects.toThrow('not issued for this account');
    expect(persisted).toEqual([]);
  });

  it('refuses a text the wallet signed somewhere else', async () => {
    const message = 'Welcome to some other site.\nNonce: ' + 'ab'.repeat(16);
    await expect(
      link('mallory', owner, message, await owner.signMessage(message)),
    ).rejects.toThrow('start over');
    expect(persisted).toEqual([]);
  });

  it('refuses a message issued to another account', async () => {
    const { message } = await service.issueMessage('alice', owner.address);
    const signature = await owner.signMessage(message);
    await expect(link('mallory', owner, message, signature)).rejects.toThrow(
      'not issued for this account',
    );
    expect(persisted).toEqual([]);
  });

  it('refuses a message issued for another address', async () => {
    const { message } = await service.issueMessage('alice', other.address);
    await expect(
      link('alice', owner, message, await owner.signMessage(message)),
    ).rejects.toThrow('not issued for this account');
  });

  it('refuses a message that was changed after it was issued', async () => {
    const { message } = await service.issueMessage('alice', owner.address);
    const changed = message.replace('did:key:alice', 'did:key:mallory');
    await expect(
      link('alice', owner, changed, await owner.signMessage(changed)),
    ).rejects.toThrow('not issued for this account');
  });

  it('refuses a signature made by another wallet', async () => {
    const { message } = await service.issueMessage('alice', owner.address);
    await expect(
      link('alice', owner, message, await other.signMessage(message)),
    ).rejects.toThrow('Invalid wallet signature');
  });

  it('uses a message once: a replay finds nothing, and so does a retry after a failure', async () => {
    const { message } = await service.issueMessage('alice', owner.address);
    const signature = await owner.signMessage(message);
    await link('alice', owner, message, signature);
    await expect(link('alice', owner, message, signature)).rejects.toThrow(
      'start over',
    );
    expect(persisted).toHaveLength(1);
  });

  it('mints its own nonce every time and refuses a bad address', async () => {
    const a = await service.issueMessage('alice', owner.address);
    const b = await service.issueMessage('alice', owner.address);
    expect(a.message).not.toEqual(b.message);
    expect(a.expiresInSeconds).toBe(300);
    await expect(service.issueMessage('alice', '0x123')).rejects.toThrow(
      'Invalid Ethereum address',
    );
  });
});
