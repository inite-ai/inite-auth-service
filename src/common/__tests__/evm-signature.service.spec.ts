import { SettingsService } from '../settings/settings.service';
import { ethers } from 'ethers';
import { EvmSignatureService } from '../evm-signature.service';

const MAGIC = '0x1626ba7e' + '00'.repeat(28);
const SUFFIX = '6492'.repeat(16);
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const wallet1271 = new ethers.Interface([
  'function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)',
]);
const multicall = new ethers.Interface([
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[])',
]);

/** The service with a stand-in for the chain. */
class OnFakeChain extends EvmSignatureService {
  calls: Array<{ to: string; data: string }> = [];
  constructor(
    rpc: string | undefined,
    private readonly chain: (to: string, data: string) => string,
  ) {
    super({ value: () => rpc ?? '' } as unknown as SettingsService);
  }
  protected override async call(to: string, data: string): Promise<string> {
    this.calls.push({ to, data });
    return this.chain(to, data);
  }
}

/**
 * Whether an address signed a text: an ordinary key without the network, a
 * contract wallet by asking the contract, an undeployed one by simulating its
 * deployment first.
 */
describe('EvmSignatureService', () => {
  const key = ethers.Wallet.createRandom();
  const contract = '0x' + 'c0'.repeat(20);
  const factory = '0x' + 'fa'.repeat(20);
  const message = 'auth.inite.ai wants you to sign in';
  const hash = ethers.hashMessage(message);
  const none = () => {
    throw new Error('the chain must not be asked');
  };

  it('accepts an ordinary key without asking the chain', async () => {
    const service = new OnFakeChain('https://rpc.test', none);
    expect(
      await service.signedBy(key.address, message, await key.signMessage(message)),
    ).toBe(true);
    expect(service.calls).toEqual([]);
  });

  it('refuses a key signature for another address, a non-hex one and an oversized one', async () => {
    const service = new OnFakeChain(undefined, none);
    const signature = await key.signMessage(message);
    expect(await service.signedBy(contract, message, signature)).toBe(false);
    expect(await service.signedBy(key.address, message, 'nonsense')).toBe(false);
    expect(
      await service.signedBy(key.address, message, '0x' + 'ab'.repeat(9000)),
    ).toBe(false);
  });

  it('asks nothing when no chain is configured: contract wallets do not pass', async () => {
    const service = new OnFakeChain(undefined, none);
    expect(await service.signedBy(contract, message, '0x1234')).toBe(false);
  });

  it('asks a contract wallet whether the signature is its own', async () => {
    const service = new OnFakeChain('https://rpc.test', () => MAGIC);
    expect(await service.signedBy(contract, message, '0x1234')).toBe(true);
    expect(service.calls).toEqual([
      {
        to: contract,
        data: wallet1271.encodeFunctionData('isValidSignature', [hash, '0x1234']),
      },
    ]);
  });

  it('refuses when the contract says anything else, or the chain fails', async () => {
    const wrong = new OnFakeChain('https://rpc.test', () => '0xffffffff' + '00'.repeat(28));
    expect(await wrong.signedBy(contract, message, '0x1234')).toBe(false);
    const empty = new OnFakeChain('https://rpc.test', () => '0x');
    expect(await empty.signedBy(contract, message, '0x1234')).toBe(false);
    const down = new OnFakeChain('https://rpc.test', () => {
      throw new Error('timeout');
    });
    expect(await down.signedBy(contract, message, '0x1234')).toBe(false);
  });

  it('refuses an address that answers with what it was sent', async () => {
    // The magic value is also the selector of the question: an echo of the
    // call data begins with it, and is not one ABI word.
    const echo = new OnFakeChain('https://rpc.test', (_to, data) => data);
    expect(await echo.signedBy(contract, message, '0x1234')).toBe(false);
    const padded = new OnFakeChain('https://rpc.test', () => MAGIC + '00'.repeat(32));
    expect(await padded.signedBy(contract, message, '0x1234')).toBe(false);
    const short = new OnFakeChain('https://rpc.test', () => '0x1626ba7e');
    expect(await short.signedBy(contract, message, '0x1234')).toBe(false);
  });

  describe('a wallet that is not deployed yet (ERC-6492)', () => {
    const wrapped =
      ethers.AbiCoder.defaultAbiCoder().encode(
        ['address', 'bytes', 'bytes'],
        [factory, '0xdeadbeef', '0x1234'],
      ) + SUFFIX;
    const answer = (results: Array<[boolean, string]>) =>
      multicall.encodeFunctionResult('aggregate3', [results]);

    it('simulates the deployment and then asks the wallet, in one call', async () => {
      const service = new OnFakeChain('https://rpc.test', () =>
        answer([
          [true, '0x'],
          [true, MAGIC],
        ]),
      );
      expect(await service.signedBy(contract, message, wrapped)).toBe(true);
      expect(service.calls).toHaveLength(1);
      expect(service.calls[0]?.to).toBe(MULTICALL3);
      const [calls] = multicall.decodeFunctionData(
        'aggregate3',
        service.calls[0]?.data ?? '0x',
      );
      expect(calls.map((c: ethers.Result) => [c[0].toLowerCase(), c[1], c[2]])).toEqual([
        [factory, true, '0xdeadbeef'],
        [
          contract,
          true,
          wallet1271.encodeFunctionData('isValidSignature', [hash, '0x1234']),
        ],
      ]);
    });

    it('accepts when the deployment fails because the wallet already exists', async () => {
      const service = new OnFakeChain('https://rpc.test', () =>
        answer([
          [false, '0x'],
          [true, MAGIC],
        ]),
      );
      expect(await service.signedBy(contract, message, wrapped)).toBe(true);
    });

    it('refuses when the wallet does not confirm, and a wrapper that is not one', async () => {
      const refused = new OnFakeChain('https://rpc.test', () =>
        answer([
          [true, '0x'],
          [false, '0x'],
        ]),
      );
      expect(await refused.signedBy(contract, message, wrapped)).toBe(false);
      const echoed = new OnFakeChain('https://rpc.test', () =>
        answer([
          [true, '0x'],
          [true, wallet1271.encodeFunctionData('isValidSignature', [hash, '0x1234'])],
        ]),
      );
      expect(await echoed.signedBy(contract, message, wrapped)).toBe(false);
      const garbage = new OnFakeChain('https://rpc.test', none);
      expect(await garbage.signedBy(contract, message, '0x1234' + SUFFIX)).toBe(false);
    });
  });
});
