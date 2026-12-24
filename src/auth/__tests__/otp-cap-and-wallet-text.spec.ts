import { ethers } from 'ethers';
import { OtpService } from '../otp/otp.service';
import { WalletAuthService } from '../wallet/wallet-auth.service';
import { EvmSignatureService } from '../../common/evm-signature.service';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';

/** A Redis whose every call yields first, so calls made together interleave. */
class InterleavingRedis {
  store = new Map<string, string>();
  private readonly tick = () => new Promise<void>((r) => setImmediate(r));
  async get(k: string) {
    await this.tick();
    return this.store.get(k) ?? null;
  }
  async set(k: string, v: string) {
    await this.tick();
    this.store.set(k, v);
  }
  async del(k: string) {
    await this.tick();
    this.store.delete(k);
  }
  async getDel(k: string) {
    await this.tick();
    const v = this.store.get(k) ?? null;
    this.store.delete(k);
    return v;
  }
  async setIfAbsent(k: string, v: string) {
    await this.tick();
    if (this.store.has(k)) return false;
    this.store.set(k, v);
    return true;
  }
  /** Atomic, as MULTI/INCR is: read and write in one step, then yield. */
  async incrWithTtl(k: string) {
    const next = Number(this.store.get(k) ?? '0') + 1;
    this.store.set(k, String(next));
    await this.tick();
    return next;
  }
}

/**
 * The attempt cap of an e-mail code is counted atomically, before the code
 * is compared: guesses that arrive together are not all tried.
 */
describe('e-mail code: the attempt cap holds under concurrency', () => {
  function build() {
    const redis = new InterleavingRedis();
    let sent = '';
    const email = { sendOtpCode: async (_to: unknown, code: string) => !!(sent = code) };
    const user = { id: 'u1', email: 'v@example.com', emailVerified: true };
    const prisma = { user: { findUnique: async () => user, update: async () => user } };
    const policy = { isRefusedEmail: () => false };
    const service = new OtpService(prisma as never, redis as never, email as never, {} as never, { enabled: false } as never, policy as never, undefined, openMailBudget());
    return { service, code: () => sent };
  }

  it('of 300 guesses sent at once with the right code past the fifth, none signs in', async () => {
    const { service, code } = build();
    await service.requestEmailLoginCode('v@example.com');
    const right = Number(code());
    const guesses = Array.from({ length: 300 }, (_, i) =>
      String((right + i - 200 + 1_000_000) % 1_000_000).padStart(6, '0'),
    );
    expect(guesses.indexOf(code())).toBe(200);
    const results = await Promise.allSettled(guesses.map((g) => service.verifyEmailLoginCode('v@example.com', g)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(0);
    // The code is burned: the right one, sent alone afterwards, no longer works.
    await expect(service.verifyEmailLoginCode('v@example.com', code())).rejects.toThrow(/invalid or expired/i);
  });

  it('the right code sent many times at once signs in exactly once', async () => {
    const { service, code } = build();
    await service.requestEmailLoginCode('v@example.com');
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => service.verifyEmailLoginCode('v@example.com', code())),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('a new code starts with a clean count', async () => {
    const { service, code } = build();
    await service.requestEmailLoginCode('v@example.com');
    const wrong = code() === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      await expect(service.verifyEmailLoginCode('v@example.com', wrong)).rejects.toThrow();
    }
    // The cooldown key stands between two sends in real time; clear it as time would.
    const redis = (service as unknown as { redis: InterleavingRedis }).redis;
    redis.store.delete('otp:cooldown:login:email:v@example.com');
    await service.requestEmailLoginCode('v@example.com');
    await expect(service.verifyEmailLoginCode('v@example.com', code())).resolves.toMatchObject({ isNewUser: false });
  });
});

/**
 * Wallet sign-in accepts only the text this server issued under the nonce:
 * domain, URI, chain, nonce and issue time all have to come back unchanged.
 */
describe('wallet sign-in verifies the whole signed message', () => {
  const settings = { value: () => '', flag: () => false };
  const config = (m: Record<string, string>) => ({ get: (k: string, d?: string) => m[k] ?? d });

  function build() {
    const redis = new InterleavingRedis();
    const prisma = {
      wallet: {
        findUnique: async () => ({ user: { id: 'owner', did: 'did:key:o' } }),
        create: jest.fn(),
      },
    };
    const service = new WalletAuthService(
      prisma as never,
      config({ RP_ID: 'auth.example', RP_ORIGIN: 'https://auth.example' }) as never,
      redis as never,
      {} as never,
      new EvmSignatureService(settings as never),
      settings as never,
    );
    return { service, wallet: ethers.Wallet.createRandom() };
  }

  it('the issued text, signed, signs in once', async () => {
    const { service, wallet } = build();
    const { message } = await service.createSiweChallenge(wallet.address);
    const signature = await wallet.signMessage(message);
    await expect(service.verifySiweLogin(message, signature)).resolves.toMatchObject({ user: { id: 'owner' } });
    await expect(service.verifySiweLogin(message, signature)).rejects.toThrow('Challenge expired or already used');
  });

  it.each([
    ['a look-alike domain that begins with ours', (m: string) => m.replace('auth.example wants', 'auth.example.evil.example wants')],
    ['another URI', (m: string) => m.replace('URI: https://auth.example', 'URI: https://evil.example')],
    ['another chain', (m: string) => m.replace('Chain ID: 1', 'Chain ID: 137')],
    ['another statement', (m: string) => m.replace('Sign in to your INITE identity.', 'Claim your reward.')],
    ['another issue time', (m: string) => m.replace(/Issued At: .*/, 'Issued At: 2020-01-01T00:00:00.000Z')],
    ['one changed character', (m: string) => m.replace('wants you', 'wants  you')],
  ])('a text with %s around a real nonce, signed by the wallet, is refused', async (_what, alter) => {
    const { service, wallet } = build();
    const { message } = await service.createSiweChallenge(wallet.address);
    const altered = alter(message);
    expect(altered).not.toBe(message);
    const signature = await wallet.signMessage(altered);
    await expect(service.verifySiweLogin(altered, signature)).rejects.toThrow('Message mismatch');
  });

  it('a challenge stored without the text bound to it is not honoured', async () => {
    const { service, wallet } = build();
    const { message, nonce } = await service.createSiweChallenge(wallet.address);
    const redis = (service as unknown as { redis: InterleavingRedis }).redis;
    redis.store.set('siwe:login:' + nonce, wallet.address.toLowerCase());
    await expect(service.verifySiweLogin(message, await wallet.signMessage(message))).rejects.toThrow(
      'Challenge expired or already used',
    );
  });
});
