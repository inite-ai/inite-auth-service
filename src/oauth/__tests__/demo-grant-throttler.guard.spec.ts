import { BadRequestException, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException, ThrottlerStorageService } from '@nestjs/throttler';
import type { OAuthClient } from '@prisma/client';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { DemoGrantBudget } from '../demo-grant-budget.service';
import { DemoGrantService } from '../demo-grant.service';
import { DemoGrantThrottlerGuard } from '../demo-grant-throttler.guard';
import { DEMO_RATE_PER_CLIENT, DEMO_RATE_PER_IP, DEMO_SUBJECT_TOKEN_TYPE } from '../demo-grant';
import { TOKEN_EXCHANGE_GRANT } from '../token-support';

/**
 * The demo grant's two buckets, on top of the token endpoint's own limit,
 * each keyed on what the caller cannot choose: the address before the client
 * is known, the client once it has authenticated. The `client_id` a request
 * writes names no bucket, so nobody can spend a named client's budget for
 * it. Real throttler machinery with the in-memory storage, so the test
 * exercises the counting, not a mock of it.
 */
const demo = (clientId: string) => ({
  grant_type: TOKEN_EXCHANGE_GRANT,
  subject_token_type: DEMO_SUBJECT_TOKEN_TYPE,
  subject_token: 'demo:owner',
  client_id: clientId,
});

describe('demo grant rate limit before the client is known (per address)', () => {
  let storage: ThrottlerStorageService;
  let guard: DemoGrantThrottlerGuard;

  beforeEach(async () => {
    storage = new ThrottlerStorageService();
    guard = new DemoGrantThrottlerGuard([{ ttl: 60_000, limit: 1000 }], storage, new Reflector());
    await guard.onModuleInit();
  });
  afterEach(() => storage.onApplicationShutdown());

  class Handler {
    token() {}
  }
  const call = (body: Record<string, unknown>, ip: string) => {
    const req = { body, ip, headers: {} };
    const res = { header: () => undefined };
    const ctx = {
      getHandler: () => Handler.prototype.token,
      getClass: () => Handler,
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    } as unknown as ExecutionContext;
    return guard.canActivate(ctx);
  };

  it('a client_id written by callers elsewhere spends nothing of that client’s budget', async () => {
    for (let i = 0; i < DEMO_RATE_PER_CLIENT * 3; i++) {
      await expect(call(demo('inite-estate'), `10.0.1.${i}`)).resolves.toBe(true);
    }
    // The product itself, from its own address, is still let through.
    await expect(call(demo('inite-estate'), '10.0.9.9')).resolves.toBe(true);
  });

  it(`stops one address after ${DEMO_RATE_PER_IP} demo requests a minute, whatever the client`, async () => {
    for (let i = 0; i < DEMO_RATE_PER_IP; i++) {
      await expect(call(demo(`inite-p${i}`), '10.0.3.1')).resolves.toBe(true);
    }
    await expect(call(demo('inite-other'), '10.0.3.1')).rejects.toBeInstanceOf(ThrottlerException);
    await expect(call(demo('inite-other'), '10.0.3.2')).resolves.toBe(true);
  });

  it('leaves every other token request to the token endpoint limit', async () => {
    const other = { grant_type: TOKEN_EXCHANGE_GRANT, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', client_id: 'inite-estate' };
    for (let i = 0; i < DEMO_RATE_PER_IP + 5; i++) {
      await expect(call(other, '10.0.4.1')).resolves.toBe(true);
      await expect(call({ grant_type: 'refresh_token', client_id: 'inite-estate' }, '10.0.4.1')).resolves.toBe(true);
    }
  });
});

describe('demo grant rate limit once the client has authenticated (per client)', () => {
  let storage: ThrottlerStorageService;
  let budget: DemoGrantBudget;

  beforeEach(() => {
    storage = new ThrottlerStorageService();
    budget = new DemoGrantBudget(storage);
  });
  afterEach(() => storage.onApplicationShutdown());

  it(`stops one client after ${DEMO_RATE_PER_CLIENT} demo requests a minute, and no other client with it`, async () => {
    for (let i = 0; i < DEMO_RATE_PER_CLIENT; i++) {
      await expect(budget.spend('inite-estate')).resolves.toBeUndefined();
    }
    await expect(budget.spend('inite-estate')).rejects.toBeInstanceOf(ThrottlerException);
    await expect(budget.spend('inite-rent')).resolves.toBeUndefined();
  });

  describe('in the grant', () => {
    const audit = { record: jest.fn(async () => undefined) };
    const metrics = { tokensIssued: { inc: jest.fn() }, tokenFailures: { inc: jest.fn() } };
    // The grant switched off: every request is refused, which is all this needs.
    const grant = () =>
      new DemoGrantService(
        {} as never,
        {} as never,
        { get: (_k: string, d?: string) => d } as never,
        fakeSettings({ DEMO_GRANT_ENABLED: 'false' }),
        audit as never,
        metrics as never,
        undefined,
        budget,
      );
    const estate = { clientId: 'inite-estate' } as unknown as OAuthClient;
    const rent = { clientId: 'inite-rent' } as unknown as OAuthClient;
    const ask = (client: OAuthClient, written: string) =>
      grant().issue({ body: demo(written) as never, client, ctx: { ip: '10.0.0.7', userAgent: 'jest' } });

    it('counts the client that authenticated, not the client_id the body repeats, and refused requests too', async () => {
      for (let i = 0; i < DEMO_RATE_PER_CLIENT; i++) {
        await expect(ask(estate, `whatever-${i}`)).rejects.toBeInstanceOf(BadRequestException);
      }
      await expect(ask(estate, 'inite-rent')).rejects.toBeInstanceOf(ThrottlerException);
      // Naming another client in the body took nothing from that client.
      await expect(ask(rent, 'inite-rent')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('a request over the budget is refused before the grant looks at it', async () => {
      for (let i = 0; i < DEMO_RATE_PER_CLIENT; i++) await budget.spend('inite-estate');
      audit.record.mockClear();
      await expect(ask(estate, 'inite-estate')).rejects.toBeInstanceOf(ThrottlerException);
      expect(audit.record).not.toHaveBeenCalled();
    });
  });
});
