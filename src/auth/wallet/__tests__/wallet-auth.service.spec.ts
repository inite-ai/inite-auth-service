import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import { ethers } from 'ethers';
import { WalletAuthService } from '../wallet-auth.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { RedisService } from '../../../common/redis.service';
import { IdentityService } from '../../../identity/identity.service';
import { EvmSignatureService } from '../../../common/evm-signature.service';
import { SettingsService } from '../../../common/settings/settings.service';

describe('WalletAuthService', () => {
  let service: WalletAuthService;
  let store: Map<string, string>;
  let prisma: {
    wallet: { findUnique: jest.Mock; create: jest.Mock };
    user: { delete: jest.Mock };
  };
  let identity: { createIdentity: jest.Mock };
  const settings: Record<string, string> = {};

  const config = {
    get: (key: string, def?: string) =>
      key === 'RP_ID'
        ? 'localhost'
        : key === 'RP_ORIGIN'
          ? 'http://localhost:3000'
          : def,
  };

  beforeEach(async () => {
    store = new Map();
    const redis = {
      set: jest.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
      getDel: jest.fn(async (k: string) => {
        const v = store.get(k) ?? null;
        store.delete(k);
        return v;
      }),
      get: jest.fn(async (k: string) => store.get(k) ?? null),
      del: jest.fn(),
    };
    prisma = {
      wallet: { findUnique: jest.fn(), create: jest.fn() },
      user: { delete: jest.fn() },
    };
    identity = { createIdentity: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        WalletAuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: RedisService, useValue: redis },
        { provide: IdentityService, useValue: identity },
        { provide: ConfigService, useValue: config },
        EvmSignatureService,
        {
          provide: SettingsService,
          useValue: { value: (key: string) => settings[key] ?? '', flag: (key: string) => (key === 'TON_WALLET_LINKING_ENABLED' ? settings[key] === 'true' : true) },
        },
      ],
    }).compile();

    service = moduleRef.get(WalletAuthService);
  });

  it('(a) stores the nonce and returns a sign-in message', async () => {
    const addr = '0x' + '1'.repeat(40);
    const { message, nonce } = await service.createSiweChallenge(addr);

    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(message).toContain('sign in');
    expect(message).toContain(`Nonce: ${nonce}`);
    expect(JSON.parse(store.get('siwe:login:' + nonce) as string)).toEqual({
      address: addr.toLowerCase(),
      messageHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it('tells the browser the WalletConnect project id set in the admin, or that there is none', () => {
    expect(service.browserConfig()).toEqual({ walletConnectProjectId: null, tonLinkingEnabled: false });
    settings.WALLETCONNECT_PROJECT_ID = 'abc123';
    expect(service.browserConfig()).toEqual({ walletConnectProjectId: 'abc123', tonLinkingEnabled: false });
    settings.TON_WALLET_LINKING_ENABLED = 'true';
    expect(service.browserConfig().tonLinkingEnabled).toBe(true);
    delete settings.TON_WALLET_LINKING_ENABLED;
    delete settings.WALLETCONNECT_PROJECT_ID;
  });

  it('rejects an invalid EVM address', async () => {
    await expect(service.createSiweChallenge('not-an-address')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('(b) verifies a good signature, JIT-creates the user, links wallet', async () => {
    const wallet = ethers.Wallet.createRandom();
    const { message } = await service.createSiweChallenge(wallet.address);
    const signature = await wallet.signMessage(message);

    const fakeUser = { id: 'u1', did: 'did:x', email: null, name: null };
    identity.createIdentity.mockResolvedValue(fakeUser);
    prisma.wallet.findUnique.mockResolvedValue(null);
    prisma.wallet.create.mockResolvedValue({});

    const result = await service.verifySiweLogin(message, signature);

    expect(result.isNewUser).toBe(true);
    expect(result.user).toBe(fakeUser);
    expect(prisma.wallet.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u1',
        address: wallet.address.toLowerCase(),
        chain: 'eip155:1',
        signature,
        message,
      }),
    });
  });

  it('returns the existing user for a known wallet (isNewUser:false)', async () => {
    const wallet = ethers.Wallet.createRandom();
    const { message } = await service.createSiweChallenge(wallet.address);
    const signature = await wallet.signMessage(message);

    const existingUser = { id: 'u2', did: 'did:y', email: null, name: null };
    prisma.wallet.findUnique.mockResolvedValue({ user: existingUser });

    const result = await service.verifySiweLogin(message, signature);

    expect(result.isNewUser).toBe(false);
    expect(result.user).toBe(existingUser);
    expect(identity.createIdentity).not.toHaveBeenCalled();
  });

  it('(c) replay: a second verify with the same nonce is rejected', async () => {
    const wallet = ethers.Wallet.createRandom();
    const { message } = await service.createSiweChallenge(wallet.address);
    const signature = await wallet.signMessage(message);

    prisma.wallet.findUnique.mockResolvedValue(null);
    identity.createIdentity.mockResolvedValue({
      id: 'u1',
      did: 'd',
      email: null,
      name: null,
    });
    prisma.wallet.create.mockResolvedValue({});

    await service.verifySiweLogin(message, signature);
    await expect(service.verifySiweLogin(message, signature)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('(d) rejects when the nonce was issued for a different address', async () => {
    const issuer = ethers.Wallet.createRandom();
    const attacker = ethers.Wallet.createRandom();
    // Challenge bound to the issuer's address...
    const { message } = await service.createSiweChallenge(issuer.address);
    // ...but signed by a different wallet.
    const signature = await attacker.signMessage(message);

    await expect(service.verifySiweLogin(message, signature)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('writes the address in its checksum form, whatever case the browser sent', async () => {
    const wallet = ethers.Wallet.createRandom();
    const { message } = await service.createSiweChallenge(wallet.address.toLowerCase());

    expect(message.split('\n')[1]).toBe(wallet.address);
    // The domain is the host of the page (RP_ORIGIN), port included.
    expect(message.split('\n')[0]).toBe('localhost:3000 wants you to sign in with your Ethereum account:');
    // The lowercase form is still what the challenge is bound to and looked up by.
    prisma.wallet.findUnique.mockResolvedValue({ user: { id: 'u2' } });
    await service.verifySiweLogin(message, await wallet.signMessage(message));
    expect(prisma.wallet.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { address: wallet.address.toLowerCase() } }),
    );
  });

  describe('two first sign-ins of one wallet at the same moment', () => {
    const taken = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

    async function signedChallenge() {
      const wallet = ethers.Wallet.createRandom();
      const { message } = await service.createSiweChallenge(wallet.address);
      return { message, signature: await wallet.signMessage(message) };
    }

    it('signs the later one in to the account that got the wallet, and leaves no empty account', async () => {
      const { message, signature } = await signedChallenge();
      const holder = { id: 'first', did: 'did:first', email: null, name: null };
      prisma.wallet.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ userId: 'first', user: holder });
      identity.createIdentity.mockResolvedValue({ id: 'second' });
      prisma.wallet.create.mockRejectedValue(taken);

      const result = await service.verifySiweLogin(message, signature);

      expect(result).toEqual({ user: holder, isNewUser: false });
      expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'second' } });
    });

    it('refuses when the account that got the wallet is disabled', async () => {
      const { message, signature } = await signedChallenge();
      prisma.wallet.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ userId: 'first', user: { id: 'first', disabledAt: new Date() } });
      identity.createIdentity.mockResolvedValue({ id: 'second' });
      prisma.wallet.create.mockRejectedValue(taken);

      await expect(service.verifySiweLogin(message, signature)).rejects.toThrow(UnauthorizedException);
      expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'second' } });
    });

    it('does not hide a failure that is not the address being taken', async () => {
      const { message, signature } = await signedChallenge();
      prisma.wallet.findUnique.mockResolvedValue(null);
      identity.createIdentity.mockResolvedValue({ id: 'second' });
      prisma.wallet.create.mockRejectedValue(new Error('database is down'));

      await expect(service.verifySiweLogin(message, signature)).rejects.toThrow('database is down');
      expect(prisma.user.delete).not.toHaveBeenCalled();
    });
  });

  it('rejects a malformed signature', async () => {
    await expect(
      service.verifySiweLogin('localhost ...\nNonce: abc', '0xdeadbeef'),
    ).rejects.toThrow(UnauthorizedException);
  });

  describe('the chain the text names', () => {
    const askChainId = () =>
      jest.spyOn(
        EvmSignatureService.prototype as unknown as { askChainId: () => Promise<number> },
        'askChainId',
      );
    const newAccount = () => {
      identity.createIdentity.mockResolvedValue({ id: 'u1', did: 'd', email: null, name: null });
      prisma.wallet.findUnique.mockResolvedValue(null);
      prisma.wallet.create.mockResolvedValue({});
    };

    afterEach(() => {
      delete settings.EVM_SIGNATURE_RPC_URL;
      jest.restoreAllMocks();
    });

    it('is 1 when no RPC is configured, and nobody is asked', async () => {
      const asked = askChainId();
      const { message } = await service.createSiweChallenge('0x' + '1'.repeat(40));
      expect(message).toContain('\nChain ID: 1\nNonce: ');
      expect(asked).not.toHaveBeenCalled();
    });

    it('is the chain of the configured RPC, in the text and in the wallet it creates', async () => {
      settings.EVM_SIGNATURE_RPC_URL = 'https://base.test';
      askChainId().mockResolvedValue(8453);
      const wallet = ethers.Wallet.createRandom();
      const { message } = await service.createSiweChallenge(wallet.address);
      expect(message).toContain('\nChain ID: 8453\nNonce: ');
      newAccount();

      await service.verifySiweLogin(message, await wallet.signMessage(message));

      expect(prisma.wallet.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ chain: 'eip155:8453', message }),
      });
    });

    it('is 1 when the RPC fails: the challenge is issued and signs in', async () => {
      settings.EVM_SIGNATURE_RPC_URL = 'https://down.test';
      askChainId().mockRejectedValue(new Error('connection refused'));
      const wallet = ethers.Wallet.createRandom();
      const { message } = await service.createSiweChallenge(wallet.address);
      expect(message).toContain('\nChain ID: 1\nNonce: ');
      newAccount();

      await service.verifySiweLogin(message, await wallet.signMessage(message));

      expect(prisma.wallet.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ chain: 'eip155:1' }),
      });
    });

    it('a text issued for one chain stays good, and keeps its chain, when the RPC changes before it is signed', async () => {
      settings.EVM_SIGNATURE_RPC_URL = 'https://base.test';
      askChainId().mockResolvedValue(8453);
      const wallet = ethers.Wallet.createRandom();
      const { message } = await service.createSiweChallenge(wallet.address);
      newAccount();

      settings.EVM_SIGNATURE_RPC_URL = 'https://polygon.test';
      jest.restoreAllMocks();
      askChainId().mockResolvedValue(137);
      await service.verifySiweLogin(message, await wallet.signMessage(message));

      expect(prisma.wallet.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ chain: 'eip155:8453' }),
      });
    });

    it('a signed text with its chain rewritten is refused', async () => {
      settings.EVM_SIGNATURE_RPC_URL = 'https://base.test';
      askChainId().mockResolvedValue(8453);
      const wallet = ethers.Wallet.createRandom();
      const { message } = await service.createSiweChallenge(wallet.address);
      const altered = message.replace('Chain ID: 8453', 'Chain ID: 1');
      expect(altered).not.toBe(message);

      await expect(
        service.verifySiweLogin(altered, await wallet.signMessage(altered)),
      ).rejects.toThrow('Message mismatch');
      expect(prisma.wallet.create).not.toHaveBeenCalled();
    });
  });
});

describe('WalletAuthService with a contract wallet', () => {
  it('signs in the address the challenge was issued for when its contract confirms', async () => {
    const store = new Map<string, string>();
    const redis = {
      set: async (k: string, v: string) => void store.set(k, v),
      getDel: async (k: string) => {
        const v = store.get(k) ?? null;
        store.delete(k);
        return v;
      },
    };
    const config = { get: (_k: string, def?: string) => def ?? 'localhost' };
    const created: Array<{ address: string; chain: string }> = [];
    const prisma = {
      wallet: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: { data: { address: string; chain: string } }) =>
          created.push(data),
        ),
      },
    };
    const asked: string[] = [];
    const signatures = {
      signedBy: jest.fn(async (address: string) => {
        asked.push(address);
        return true;
      }),
      chainId: async () => 8453,
    };
    const service = new WalletAuthService(
      prisma as never,
      config as never,
      redis as never,
      { createIdentity: async () => ({ id: 'u1' }) } as never,
      signatures as never,
      { value: () => '', flag: () => true } as never,
    );
    const contract = '0x' + 'C0'.repeat(20);

    const { message } = await service.createSiweChallenge(contract);
    const out = await service.verifySiweLogin(message, '0x1234');

    expect(out.isNewUser).toBe(true);
    expect(asked).toEqual([contract.toLowerCase()]);
    expect(created[0]?.address).toBe(contract.toLowerCase());
    // The chain its contract was asked on is the one the text names and the row keeps.
    expect(message).toContain('\nChain ID: 8453\n');
    expect(created[0]?.chain).toBe('eip155:8453');

    // A text for another address cannot ride on this address's nonce.
    const again = await service.createSiweChallenge(contract);
    const swapped = again.message.replace(ethers.getAddress(contract), '0x' + 'aa'.repeat(20));
    expect(swapped).not.toBe(again.message);
    await expect(service.verifySiweLogin(swapped, '0x1234')).rejects.toThrow(
      'Message mismatch',
    );
  });
});
