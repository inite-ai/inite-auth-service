import { WalletAuthService } from '../wallet/wallet-auth.service';
import { FederationService } from '../federation/federation.service';
import type { NormalizedProfile } from '../federation/contracts/normalized-profile';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { problemDocument } from '../../common/problem/problem';
import { refusalMark } from '../../common/problem/refusal';
import { fakeSubnetLimiter } from '../../common/signup/signup-policy.test-fixture';
import { SignupPolicyService } from '../../common/signup/signup-policy.service';
import { requestContext } from '../../common/request-context';
import { captureSecurityEvents } from '../../security-events/security-events.test-fixture';

/**
 * Every door that makes an account out of a sign-in by somebody unknown:
 *  - has a switch; off, the unknown caller is refused and NOTHING is
 *    written, while an account that exists signs in as before;
 *  - counts the new account against the per-network limit and against one
 *    ceiling for everyone together, so neither is passed by switching door
 *    or network;
 *  - logs one line per account, with no address in it.
 */
const ADDRESS = '0x' + 'ab'.repeat(20);

function policyFor(env: Record<string, string | undefined>) {
  const { limiter, redis, events } = fakeSubnetLimiter(env);
  return { policy: new SignupPolicyService(fakeSettings(env), limiter), redis, events };
}

function walletWorld(env: Record<string, string | undefined>, shared?: ReturnType<typeof policyFor>) {
  const store = new Map<string, string>();
  const redis = {
    set: async (k: string, v: string) => void store.set(k, v),
    getDel: async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    },
  };
  let seq = 0;
  const wallets = new Map<string, { user: { id: string } }>();
  const prisma = {
    wallet: {
      findUnique: jest.fn(async ({ where }: { where: { address: string } }) => wallets.get(where.address) ?? null),
      create: jest.fn(async ({ data }: { data: { address: string; userId: string } }) => {
        wallets.set(data.address, { user: { id: data.userId } });
        return data;
      }),
    },
  };
  const identity = { createIdentity: jest.fn(async () => ({ id: `u${++seq}` })) };
  const config = { get: (_k: string, d?: string) => d };
  const signatures = { signedBy: async () => true, chainId: async () => 1 };
  const { policy, events } = shared ?? policyFor(env);
  const service = new WalletAuthService(
    prisma as never,
    config as never,
    redis as never,
    identity as never,
    signatures as never,
    fakeSettings(env),
    policy,
  );
  const signIn = async (address = ADDRESS) => {
    const { message } = await service.createSiweChallenge(address);
    return service.verifySiweLogin(message, '0xsig');
  };
  return { service, prisma, identity, wallets, events, signIn };
}

const fromNetwork = <T>(ip: string, fn: () => Promise<T>): Promise<T> =>
  requestContext.run({ requestId: 'r', ip }, fn);

const wallet = (n: number) => '0x' + n.toString(16).padStart(40, '0');

describe('doors that create an account from a sign-in', () => {
  describe('wallet sign-in', () => {
    it('on (the default), a wallet nobody holds gets an account', async () => {
      const w = walletWorld({});
      await expect(w.signIn()).resolves.toMatchObject({ isNewUser: true });
      expect(w.prisma.wallet.create).toHaveBeenCalledTimes(1);
    });

    it('off, a wallet nobody holds is refused with 403 and no row is created', async () => {
      const w = walletWorld({ WALLET_SIGNUP_ENABLED: 'false' });
      await expect(w.signIn()).rejects.toMatchObject({
        status: 403,
        response: expect.objectContaining({ error: 'signup_disabled' }),
      });
      expect(w.identity.createIdentity).not.toHaveBeenCalled();
      expect(w.prisma.wallet.create).not.toHaveBeenCalled();
    });

    it('off, the refusal is the problem signup_disabled, with the members it always had', async () => {
      const w = walletWorld({ WALLET_SIGNUP_ENABLED: 'false' });
      const error: unknown = await w.signIn().catch((e: unknown) => e);
      expect(refusalMark(error)).toEqual({ code: 'signup_disabled', reason: 'signup_disabled' });
      expect(problemDocument(error)).toMatchObject({
        status: 403,
        body: {
          code: 'signup_disabled',
          statusCode: 403,
          error: 'signup_disabled',
          message: expect.stringContaining('No account is linked to this wallet'),
        },
      });
    });

    it('off, a wallet that has an account still signs in', async () => {
      const w = walletWorld({ WALLET_SIGNUP_ENABLED: 'false' });
      w.wallets.set(ADDRESS, { user: { id: 'existing' } });
      await expect(w.signIn()).resolves.toEqual({ user: { id: 'existing' }, isNewUser: false });
      expect(w.identity.createIdentity).not.toHaveBeenCalled();
    });

    it('a new wallet account counts against the per-network sign-up limit', async () => {
      const w = walletWorld({ SIGNUP_SUBNET_LIMIT: '2' });
      await fromNetwork('203.0.113.1', () => w.signIn(wallet(1)));
      await fromNetwork('203.0.113.2', () => w.signIn(wallet(2)));
      // A third address of the same /24, a third wallet: no account.
      await expect(fromNetwork('203.0.113.3', () => w.signIn(wallet(3)))).rejects.toMatchObject({ status: 429 });
      expect(w.identity.createIdentity).toHaveBeenCalledTimes(2);
      expect(w.prisma.wallet.create).toHaveBeenCalledTimes(2);
      // Signing in to one of the two that exist is not a sign-up.
      await expect(fromNetwork('203.0.113.3', () => w.signIn(wallet(1)))).resolves.toMatchObject({
        isNewUser: false,
      });
    });
  });

  describe('one ceiling for everyone together', () => {
    it('holds across networks and across doors, answers 429 and records the event', async () => {
      const env = { SIGNUP_GLOBAL_HOURLY_LIMIT: '3' };
      const shared = policyFor(env);
      const w = walletWorld(env, shared);
      // Three accounts from three unrelated networks, by two doors.
      await fromNetwork('198.51.100.7', () => w.signIn(wallet(1)));
      await fromNetwork('203.0.113.7', () => w.signIn(wallet(2)));
      await fromNetwork('192.0.2.7', () => shared.policy.countSignup('password'));
      // The fourth, from a fourth network, by either door.
      await expect(fromNetwork('100.64.0.7', () => w.signIn(wallet(4)))).rejects.toMatchObject({
        status: 429,
        response: expect.objectContaining({ error: 'signup_rate_limited' }),
      });
      await expect(fromNetwork('100.64.9.7', () => shared.policy.countSignup('email-code'))).rejects.toMatchObject({
        status: 429,
      });
      expect(w.identity.createIdentity).toHaveBeenCalledTimes(2);
      expect(shared.events).toEqual(
        expect.arrayContaining([expect.objectContaining({ event: 'auth.flood.signup_ceiling', success: false })]),
      );
    });

    it('is 60 an hour when not set, and 0 turns it off', async () => {
      const byDefault = policyFor({ SIGNUP_SUBNET_LIMIT: '0' });
      for (let i = 0; i < 60; i++) await byDefault.policy.countSignup('password');
      await expect(byDefault.policy.countSignup('password')).rejects.toMatchObject({ status: 429 });

      const off = policyFor({ SIGNUP_SUBNET_LIMIT: '0', SIGNUP_GLOBAL_HOURLY_LIMIT: '0' });
      for (let i = 0; i < 200; i++) await off.policy.countSignup('password');
    });
  });

  describe('sign-in providers and Telegram', () => {
    const profile = (over: Partial<NormalizedProfile> = {}): NormalizedProfile =>
      ({
        provider: 'github',
        subject: 'sub-1',
        email: null,
        emailVerified: false,
        displayName: null,
        avatarUrl: null,
        ...over,
      }) as NormalizedProfile;

    function federation(env: Record<string, string | undefined>) {
      const linked = new Map<string, { id: string; user: { id: string } }>();
      const prisma = {
        oAuthIdentity: {
          findUnique: jest.fn(
            async ({ where }: { where: { provider_providerSubject: { provider: string; providerSubject: string } } }) =>
              linked.get(`${where.provider_providerSubject.provider}:${where.provider_providerSubject.providerSubject}`) ?? null,
          ),
          update: jest.fn(async () => ({})),
          create: jest.fn(async () => ({})),
          upsert: jest.fn(async () => ({})),
        },
        user: { findUnique: jest.fn(async () => null), update: jest.fn() },
      };
      const identity = { createIdentity: jest.fn(async () => ({ id: 'new-user' })) };
      const { policy } = policyFor(env);
      const service = new FederationService(
        prisma as never,
        {} as never,
        identity as never,
        {} as never,
        undefined,
        policy,
      );
      return { service, prisma, identity, linked };
    }

    it('on (the default), a first sign-in creates the account', async () => {
      const f = federation({});
      await expect(f.service.resolveUser(profile())).resolves.toMatchObject({ isNewUser: true });
      await expect(f.service.resolveUser(profile({ provider: 'telegram' }))).resolves.toMatchObject({
        isNewUser: true,
      });
    });

    it('a closed door answers the problem signup_disabled, with the members it always had', async () => {
      const f = federation({ FEDERATION_SIGNUP_ENABLED: 'false' });
      const error: unknown = await f.service.resolveUser(profile()).catch((e: unknown) => e);
      expect(refusalMark(error)).toEqual({ code: 'signup_disabled', reason: 'signup_disabled' });
      expect(problemDocument(error)).toMatchObject({
        status: 403,
        body: {
          code: 'signup_disabled',
          statusCode: 403,
          error: 'signup_disabled',
          message: expect.stringContaining('New accounts cannot be created by this sign-in method'),
        },
      });
    });

    it.each([
      ['FEDERATION_SIGNUP_ENABLED', 'github'],
      ['TELEGRAM_SIGNUP_ENABLED', 'telegram'],
    ])('%s off: an unknown %s user is refused with 403 and no row is created', async (key, provider) => {
      const f = federation({ [key]: 'false' });
      await expect(f.service.resolveUser(profile({ provider }))).rejects.toMatchObject({
        status: 403,
        response: expect.objectContaining({ error: 'signup_disabled' }),
      });
      expect(f.identity.createIdentity).not.toHaveBeenCalled();
      expect(f.prisma.oAuthIdentity.create).not.toHaveBeenCalled();
      expect(f.prisma.oAuthIdentity.upsert).not.toHaveBeenCalled();
    });

    it('each switch closes its own door only', async () => {
      const f = federation({ TELEGRAM_SIGNUP_ENABLED: 'false' });
      await expect(f.service.resolveUser(profile())).resolves.toMatchObject({ isNewUser: true });
    });

    it('off, a linked identity still signs in', async () => {
      const f = federation({ FEDERATION_SIGNUP_ENABLED: 'false', TELEGRAM_SIGNUP_ENABLED: 'false' });
      f.linked.set('github:sub-1', { id: 'i1', user: { id: 'existing' } });
      await expect(f.service.resolveUser(profile())).resolves.toMatchObject({ isNewUser: false });
      expect(f.identity.createIdentity).not.toHaveBeenCalled();
    });

    it('a new account by this door counts against the same limits', async () => {
      const f = federation({ SIGNUP_GLOBAL_HOURLY_LIMIT: '1' });
      await f.service.resolveUser(profile());
      await expect(f.service.resolveUser(profile({ subject: 'sub-2' }))).rejects.toMatchObject({ status: 429 });
      expect(f.identity.createIdentity).toHaveBeenCalledTimes(1);
    });
  });

  describe('the security event of every account created', () => {
    it('names the door, the user id and whether a contact was proven, and no wallet or e-mail address', async () => {
      const captured = captureSecurityEvents();
      try {
        const w = walletWorld({});
        await fromNetwork('203.0.113.9', () => w.signIn());
      } finally {
        captured.restore();
      }
      const line = captured.parsed().find((l) => l.event === 'account.created');
      expect(line).toMatchObject({
        stream: 'security_event',
        event: 'account.created',
        outcome: 'success',
        door: 'wallet',
        subjectUserId: 'u1',
        clientId: null,
        details: { contactProven: false },
        // The client address is a field of its own (the trusted-proxy
        // resolution), with its network; it is nowhere else in the event.
        ip: '203.0.113.9',
        ipNet: '203.0.113.0/24',
      });
      expect(JSON.stringify(line)).not.toContain(ADDRESS);
      expect(JSON.stringify(line!.details)).not.toContain('203.0.113');
    });
  });
});
