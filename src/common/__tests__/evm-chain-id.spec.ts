import { SettingsService } from '../settings/settings.service';
import { EvmSignatureService, chainNamedIn } from '../evm-signature.service';

/** The service with a stand-in for the node that reports its chain. */
class OnFakeNode extends EvmSignatureService {
  asked: string[] = [];
  rpc = '';
  protected override readonly chainIdWaitMs = 40;
  constructor(private readonly node: (url: string) => Promise<number>) {
    super({ value: () => this.rpc } as unknown as SettingsService);
  }
  protected override askChainId(url: string): Promise<number> {
    this.asked.push(url);
    return this.node(url);
  }
}

/** The real `eth_chainId` request, with `fetch` standing in for the node. */
class OverHttp extends EvmSignatureService {
  constructor() {
    super({ value: () => 'https://rpc.test' } as unknown as SettingsService);
  }
}

const never = (): Promise<number> => new Promise(() => undefined);

/**
 * The chain id written into the text a wallet signs: what the configured RPC
 * reports, 1 otherwise, and never a reason for a challenge to fail or wait.
 */
describe('EvmSignatureService.chainId', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('is 1 without asking anybody when no RPC is configured', async () => {
    const service = new OnFakeNode(async () => 8453);
    expect(await service.chainId()).toBe(1);
    expect(service.asked).toEqual([]);
  });

  it('is what the RPC reports, asked once and then remembered', async () => {
    const service = new OnFakeNode(async () => 8453);
    service.rpc = 'https://base.test';
    expect(await service.chainId()).toBe(8453);
    expect(await service.chainId()).toBe(8453);
    expect(service.asked).toEqual(['https://base.test']);
  });

  it('asks once for challenges written at the same moment', async () => {
    const service = new OnFakeNode(async () => 8453);
    service.rpc = 'https://base.test';
    expect(await Promise.all([service.chainId(), service.chainId(), service.chainId()])).toEqual([
      8453, 8453, 8453,
    ]);
    expect(service.asked).toHaveLength(1);
  });

  it('follows the setting: another URL is asked at once, and removing it gives 1', async () => {
    const ids: Record<string, number> = { 'https://base.test': 8453, 'https://polygon.test': 137 };
    const service = new OnFakeNode(async (url) => ids[url] ?? 1);
    service.rpc = 'https://base.test';
    expect(await service.chainId()).toBe(8453);
    service.rpc = 'https://polygon.test';
    expect(await service.chainId()).toBe(137);
    service.rpc = '';
    expect(await service.chainId()).toBe(1);
    service.rpc = 'https://base.test';
    expect(await service.chainId()).toBe(8453);
    expect(service.asked).toEqual([
      'https://base.test',
      'https://polygon.test',
      'https://base.test',
    ]);
  });

  it('asks again after ten minutes', async () => {
    jest.useFakeTimers();
    const service = new OnFakeNode(async () => 8453);
    service.rpc = 'https://base.test';
    await service.chainId();
    jest.setSystemTime(Date.now() + 9 * 60 * 1000);
    await service.chainId();
    expect(service.asked).toHaveLength(1);
    jest.setSystemTime(Date.now() + 2 * 60 * 1000);
    await service.chainId();
    expect(service.asked).toHaveLength(2);
  });

  it('is 1, not an error, when the RPC fails, and the failure is remembered only briefly', async () => {
    jest.useFakeTimers();
    let up = false;
    const service = new OnFakeNode(async () => {
      if (!up) throw new Error('connection refused');
      return 8453;
    });
    service.rpc = 'https://base.test';
    expect(await service.chainId()).toBe(1);
    expect(await service.chainId()).toBe(1);
    expect(service.asked).toHaveLength(1);

    up = true;
    jest.setSystemTime(Date.now() + 16 * 1000);
    expect(await service.chainId()).toBe(8453);
  });

  it('keeps the id a node reported when the node later stops answering', async () => {
    jest.useFakeTimers();
    let up = true;
    const service = new OnFakeNode(async () => {
      if (!up) throw new Error('connection refused');
      return 8453;
    });
    service.rpc = 'https://base.test';
    expect(await service.chainId()).toBe(8453);
    up = false;
    jest.setSystemTime(Date.now() + 11 * 60 * 1000);
    expect(await service.chainId()).toBe(8453);
    expect(service.asked).toHaveLength(2);
  });

  it('does not wait on a node that never answers', async () => {
    const service = new OnFakeNode(never);
    service.rpc = 'https://slow.test';
    const started = Date.now();
    expect(await service.chainId()).toBe(1);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('reads the hex id of an eth_chainId answer, with a time limit on the request', async () => {
    const fetched = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      json: async () => ({ jsonrpc: '2.0', id: 1, result: '0x2105' }),
    } as Response);
    expect(await new OverHttp().chainId()).toBe(8453);
    const [url, init] = fetched.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://rpc.test');
    expect(JSON.parse(init.body as string)).toMatchObject({ method: 'eth_chainId', params: [] });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ['an error body', { error: { code: -32601, message: 'no such method' } }],
    ['a number', { result: 8453 }],
    ['zero', { result: '0x0' }],
    ['a value that is not hex', { result: '8453' }],
    ['an absurdly long value', { result: '0x' + 'f'.repeat(40) }],
  ])('is 1 when the node answers with %s', async (_what, body) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({ json: async () => body } as Response);
    expect(await new OverHttp().chainId()).toBe(1);
  });

  it('is 1 when the request itself is refused', async () => {
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));
    expect(await new OverHttp().chainId()).toBe(1);
  });
});

describe('chainNamedIn', () => {
  it('gives the CAIP-2 id of the chain a signed text names', () => {
    expect(chainNamedIn('a\nChain ID: 8453\nNonce: x')).toBe('eip155:8453');
    expect(chainNamedIn('a\nChain ID: 1\nNonce: x')).toBe('eip155:1');
  });

  it('is eip155:1 for a text that names none, and reads only a whole line', () => {
    expect(chainNamedIn('no chain here')).toBe('eip155:1');
    expect(chainNamedIn('Statement about Chain ID: 137 inline')).toBe('eip155:1');
    expect(chainNamedIn('Chain ID: 0')).toBe('eip155:1');
  });
});
