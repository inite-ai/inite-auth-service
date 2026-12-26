import { ethers } from 'ethers';
import { WalletAuthService } from '../../../auth/wallet/wallet-auth.service';
import { FederationService } from '../../../auth/federation/federation.service';
import { TelegramAuthController } from '../../../auth/telegram/telegram-auth.controller';
import { EvmSignatureService } from '../../evm-signature.service';
import { fakeSettings } from '../../settings/settings.test-fixture';
import { settingDef } from '../../settings/settings.registry';
import type { ChallengeService } from '../../challenge/challenge.service';
import { SignupPolicyService } from '../signup-policy.service';
import { fakeSubnetLimiter } from '../signup-policy.test-fixture';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../../../security-events/security-events.test-fixture';
import { emailLookup } from '../../email-identity.test-fixture';

/**
 * A first sign-in by wallet or Telegram creates an account with no e-mail
 * address. With the challenge on for sign-ups it must be solved for that,
 * and only for that: a wallet or Telegram user who has an account is never
 * asked. Such accounts also have an hourly ceiling of their own.
 */
const CHALLENGE_FAILED = { status: 403, response: { error: 'challenge_failed' } };
const TOO_MANY = { status: 429, response: { error: 'signup_rate_limited' } };

function fakeChallenge(on: boolean) {
  const verify = jest.fn(async (input: { token?: string }) =>
    input.token === 'solved'
      ? ({ result: 'passed' } as const)
      : ({
          result: 'failed',
          codes: [input.token ? 'invalid-input-response' : 'missing-input-response'],
        } as const),
  );
  return {
    verify,
    service: { applies: () => on, failOpen: () => false, verify } as unknown as ChallengeService,
  };
}

function policyWith(env: Record<string, string | undefined>, challengeOn: boolean) {
  const { limiter, redis } = fakeSubnetLimiter(env);
  const challenge = fakeChallenge(challengeOn);
  return {
    policy: new SignupPolicyService(fakeSettings(env), limiter, undefined, challenge.service),
    challenge,
    redis,
  };
}

let events: CapturedSecurityEvents;
beforeEach(() => (events = captureSecurityEvents()));
afterEach(() => events.restore());

describe('a wallet sign-in answers the challenge only when it creates an account', () => {
  function build(
    opts: { challengeOn?: boolean; known?: boolean; env?: Record<string, string> } = {},
  ) {
    const env = opts.env ?? {};
    const store = new Map<string, string>();
    const redis = {
      set: async (k: string, v: string) => void store.set(k, v),
      getDel: async (k: string) => {
        const v = store.get(k) ?? null;
        store.delete(k);
        return v;
      },
    };
    const user = { id: 'u1', did: 'did:x', email: null, name: null };
    const prisma = {
      wallet: {
        findUnique: jest.fn(async () => (opts.known ? { user } : null)),
        create: jest.fn(async () => ({})),
      },
    };
    const identity = { createIdentity: jest.fn(async () => user) };
    const { policy, challenge } = policyWith(env, opts.challengeOn ?? true);
    const service = new WalletAuthService(
      prisma as never,
      { get: (_k: string, d?: string) => d } as never,
      redis as never,
      identity as never,
      new EvmSignatureService({ value: () => '' } as never),
      fakeSettings(env),
      policy,
    );
    return { service, prisma, identity, challenge };
  }

  async function signed(service: WalletAuthService, wallet = ethers.Wallet.createRandom()) {
    const { message } = await service.createSiweChallenge(wallet.address);
    return { message, signature: await wallet.signMessage(message) };
  }
  const ROUTE = 'POST /v1/auth/wallet/siwe/verify';

  it('signs a known wallet in without a token, and asks the verifier nothing', async () => {
    const { service, challenge, identity } = build({ known: true });
    const { message, signature } = await signed(service);
    await expect(
      service.verifySiweLogin(message, signature, { route: ROUTE }),
    ).resolves.toMatchObject({ isNewUser: false });
    expect(challenge.verify).not.toHaveBeenCalled();
    expect(identity.createIdentity).not.toHaveBeenCalled();
  });

  it('refuses to create an account without a solved challenge, and writes nothing', async () => {
    const { service, identity, prisma } = build();
    const { message, signature } = await signed(service);
    await expect(
      service.verifySiweLogin(message, signature, { route: ROUTE }),
    ).rejects.toMatchObject(CHALLENGE_FAILED);
    expect(identity.createIdentity).not.toHaveBeenCalled();
    expect(prisma.wallet.create).not.toHaveBeenCalled();
    expect(events.records).toEqual([
      // The reason is of the closed set; the verifier's own word is a detail.
      expect.objectContaining({
        event: 'challenge.failed',
        reason: 'challenge_failed',
        details: expect.objectContaining({ verifier: 'missing-input-response' }),
      }),
    ]);
  });

  it('creates the account once the challenge is solved, for the action of this door', async () => {
    const { service, identity, challenge } = build();
    const { message, signature } = await signed(service);
    await expect(
      service.verifySiweLogin(message, signature, { token: 'solved', route: ROUTE }),
    ).resolves.toMatchObject({ isNewUser: true });
    expect(challenge.verify).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'solved', action: 'wallet_signup' }),
    );
    expect(identity.createIdentity).toHaveBeenCalledTimes(1);
  });

  it('asks nothing while the challenge is off', async () => {
    const { service, challenge } = build({ challengeOn: false });
    const { message, signature } = await signed(service);
    await expect(service.verifySiweLogin(message, signature)).resolves.toMatchObject({
      isNewUser: true,
    });
    expect(challenge.verify).not.toHaveBeenCalled();
  });

  it('answers a caller who cannot sign for the wallet the same, known or not: nothing is looked up', async () => {
    for (const known of [true, false]) {
      const { service, prisma, challenge } = build({ known });
      const { message } = await signed(service);
      const other = await ethers.Wallet.createRandom().signMessage(message);
      await expect(service.verifySiweLogin(message, other, { route: ROUTE })).rejects.toMatchObject(
        { status: 401, message: 'Invalid signature' },
      );
      expect(prisma.wallet.findUnique).not.toHaveBeenCalled();
      expect(challenge.verify).not.toHaveBeenCalled();
    }
  });

  it('still creates nothing while wallet sign-up is switched off, challenge solved or not', async () => {
    const { service, identity, challenge } = build({ env: { WALLET_SIGNUP_ENABLED: 'false' } });
    const { message, signature } = await signed(service);
    await expect(
      service.verifySiweLogin(message, signature, { token: 'solved', route: ROUTE }),
    ).rejects.toMatchObject({ status: 403, response: { error: 'signup_disabled' } });
    expect(challenge.verify).not.toHaveBeenCalled();
    expect(identity.createIdentity).not.toHaveBeenCalled();
  });
});

describe('accounts created without an e-mail address have an hourly ceiling of their own', () => {
  it('is five an hour unless an operator says otherwise', () => {
    expect(settingDef('SIGNUP_NO_EMAIL_HOURLY_LIMIT')).toMatchObject({
      type: 'text',
      default: '5',
    });
  });

  it('counts wallet and Telegram together, and refuses the sixth', async () => {
    const { policy } = policyWith({}, false);
    for (const door of ['wallet', 'telegram', 'wallet', 'telegram', 'federation'] as const) {
      await expect(policy.admitWithoutEmail(door)).resolves.toBeUndefined();
    }
    await expect(policy.admitWithoutEmail('wallet')).rejects.toMatchObject(TOO_MANY);
  });

  it('is counted in addition to the ceiling for every door, in a fixed hour', async () => {
    const { policy, redis } = policyWith({}, false);
    await policy.admitWithoutEmail('wallet');
    expect(redis.counts.get('signup:no-email')).toBe(1);
    expect(redis.counts.get('signup:global')).toBe(1);
    expect(redis.ttls.get('signup:no-email')).toBe(3600);
  });

  it('does not count an account created with an address', async () => {
    const { policy, redis } = policyWith({}, false);
    for (let i = 0; i < 8; i += 1) await policy.admit('federation');
    expect(redis.counts.get('signup:no-email')).toBeUndefined();
  });

  it('follows the setting, and 0 turns it off', async () => {
    const two = policyWith({ SIGNUP_NO_EMAIL_HOURLY_LIMIT: '2' }, false).policy;
    await two.admitWithoutEmail('wallet');
    await two.admitWithoutEmail('wallet');
    await expect(two.admitWithoutEmail('wallet')).rejects.toMatchObject(TOO_MANY);
    const off = policyWith(
      { SIGNUP_NO_EMAIL_HOURLY_LIMIT: '0', SIGNUP_SUBNET_LIMIT: '0' },
      false,
    ).policy;
    for (let i = 0; i < 12; i += 1)
      await expect(off.admitWithoutEmail('wallet')).resolves.toBeUndefined();
  });

  it('a refused challenge is not counted', async () => {
    const { policy, redis } = policyWith({}, true);
    await expect(policy.admitWithoutEmail('wallet', { route: 'r' })).rejects.toMatchObject(
      CHALLENGE_FAILED,
    );
    expect(redis.counts.size).toBe(0);
  });
});

describe('a first sign-in through a provider or Telegram', () => {
  const user = { id: 'u1', did: 'did:x', email: null, name: null };
  function federation(policy: SignupPolicyService) {
    const prisma = {
      oAuthIdentity: { findUnique: jest.fn(async () => null), create: jest.fn(async () => ({})) },
      $queryRaw: emailLookup(),
      user: { findUnique: jest.fn(async () => null), update: jest.fn(async () => user) },
    };
    const identity = { createIdentity: jest.fn(async () => user) };
    const service = new FederationService(
      prisma as never,
      {} as never,
      identity as never,
      {} as never,
      undefined,
      policy,
    );
    return { service, identity };
  }
  const profile = (provider: string, email: string | null = null) => ({
    provider,
    subject: '42',
    email,
    emailVerified: !!email,
    displayName: null,
    avatarUrl: null,
    raw: {},
  });

  it('Telegram: creates the account only with the challenge solved, at the start or in the request', async () => {
    const { policy, challenge } = policyWith({}, true);
    const { service, identity } = federation(policy);
    await expect(service.resolveUser(profile('telegram'), { route: 'r' })).rejects.toMatchObject(
      CHALLENGE_FAILED,
    );
    expect(identity.createIdentity).not.toHaveBeenCalled();
    await expect(
      service.resolveUser(profile('telegram'), { passed: true, route: 'r' }),
    ).resolves.toMatchObject({ isNewUser: true });
    await expect(
      service.resolveUser(profile('telegram'), { token: 'solved', route: 'r' }),
    ).resolves.toMatchObject({ isNewUser: true });
    expect(challenge.verify).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'telegram_signup' }),
    );
  });

  it('a Telegram Mini App: creates the account with no challenge to answer, counted against the same ceiling', async () => {
    const { policy, challenge, redis } = policyWith({}, true);
    const { service, identity } = federation(policy);
    // What TelegramAuthController.webapp passes: the Mini App has no page of this server's.
    const miniApp = { noPage: true, route: 'POST /v1/auth/telegram/webapp' };
    await expect(service.resolveUser(profile('telegram'), miniApp)).resolves.toMatchObject({
      isNewUser: true,
    });
    expect(challenge.verify).not.toHaveBeenCalled();
    expect(identity.createIdentity).toHaveBeenCalledTimes(1);
    expect(redis.counts.get('signup:no-email')).toBe(1);
    expect(redis.counts.get('signup:global')).toBe(1);
    expect(events.records).toEqual([
      expect.objectContaining({
        event: 'account.created',
        door: 'telegram',
        details: expect.objectContaining({ contactProven: true }),
      }),
    ]);
  });

  it('a Telegram Mini App: past the hourly ceiling no account is created, whatever the door brought', async () => {
    const { policy } = policyWith({ SIGNUP_NO_EMAIL_HOURLY_LIMIT: '2' }, true);
    const { service, identity } = federation(policy);
    const miniApp = { noPage: true, route: 'POST /v1/auth/telegram/webapp' };
    await service.resolveUser(profile('telegram'), miniApp);
    await service.resolveUser(profile('telegram'), miniApp);
    await expect(service.resolveUser(profile('telegram'), miniApp)).rejects.toMatchObject(TOO_MANY);
    expect(identity.createIdentity).toHaveBeenCalledTimes(2);
  });

  it('a Telegram Mini App: with the door switched off no account is created', async () => {
    const { policy } = policyWith({ TELEGRAM_SIGNUP_ENABLED: 'false' }, true);
    const { service, identity } = federation(policy);
    await expect(
      service.resolveUser(profile('telegram'), { noPage: true, route: 'r' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(identity.createIdentity).not.toHaveBeenCalled();
  });

  it('the Mini App endpoint tells the door it has no page, and reads no token from the request', async () => {
    const issueCode = jest.fn(async () => ({ code: 'c', is_new_user: true }));
    const controller = new TelegramAuthController(
      {} as never,
      { issueCode } as never,
      { get: (_k: string, d?: string) => d ?? 'http://localhost:3000' } as never,
    );
    const body = { init_data: 'x', client_id: 'app' };
    await controller.webapp(body as never);
    expect(issueCode).toHaveBeenCalledWith(body, {
      noPage: true,
      route: 'POST /v1/auth/telegram/webapp',
    });
  });

  it('a wallet cannot be let off the challenge the same way: only a solved token creates its account', async () => {
    const { policy } = policyWith({}, true);
    await expect(policy.admitWithoutEmail('wallet', { route: 'r' })).rejects.toMatchObject(
      CHALLENGE_FAILED,
    );
    await expect(
      policy.admitWithoutEmail('wallet', { token: 'solved', route: 'r' }),
    ).resolves.toBeUndefined();
  });

  it('a provider that vouches for no address: counted against the same ceiling, not challenged', async () => {
    const { policy, challenge, redis } = policyWith({}, true);
    const { service } = federation(policy);
    await service.resolveUser(profile('github'));
    expect(challenge.verify).not.toHaveBeenCalled();
    expect(redis.counts.get('signup:no-email')).toBe(1);
    await service.resolveUser(profile('google', 'a@example.org'));
    expect(redis.counts.get('signup:no-email')).toBe(1);
    expect(redis.counts.get('signup:global')).toBe(2);
  });

  it('the Telegram widget: a token sent at the start is verified there and remembered with the state', async () => {
    const { policy, challenge } = policyWith({}, true);
    const startWidget = jest.fn(async () => ({ state: 's', bot: { username: 'b', botId: '1' } }));
    const controller = new TelegramAuthController(
      { startWidget } as never,
      {} as never,
      { get: (_k: string, d?: string) => d ?? 'http://localhost:3000' } as never,
      policy,
    );
    const res = { cookie: jest.fn() };
    await controller.start(
      { client_id: 'app' },
      res as never,
      { headers: { 'x-turnstile-token': 'solved' } } as never,
    );
    expect(startWidget).toHaveBeenLastCalledWith('', { client_id: 'app' }, true);
    expect(challenge.verify).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'telegram_signup' }),
    );
    // Without one the start still answers: a linked Telegram user signs in unasked.
    await controller.start({ client_id: 'app' }, res as never, { headers: {} } as never);
    expect(startWidget).toHaveBeenLastCalledWith('', { client_id: 'app' }, false);
    await controller.start(
      { client_id: 'app' },
      res as never,
      { headers: { 'x-turnstile-token': 'wrong' } } as never,
    );
    expect(startWidget).toHaveBeenLastCalledWith('', { client_id: 'app' }, false);
  });

  it('the Telegram widget: a new account without the challenge goes back to the page to solve it', async () => {
    const { policy } = policyWith({}, true);
    const { service } = federation(policy);
    const completeWidget = jest.fn(() =>
      service.resolveUser(profile('telegram'), { passed: false, route: 'r' }),
    );
    const controller = new TelegramAuthController(
      { completeWidget } as never,
      {} as never,
      { get: (_k: string, d?: string) => d ?? 'http://localhost:3000' } as never,
      policy,
    );
    const res = { clearCookie: jest.fn(), redirect: jest.fn() };
    await controller.callback({}, { cookies: {} } as never, res as never);
    expect(res.redirect).toHaveBeenCalledWith(
      'http://localhost:3000/login?federation_error=challenge_required',
    );
  });
});
