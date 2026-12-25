import { Controller, Get, type ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { problemDocument } from '../../common/problem/problem';
import { refusalMark } from '../../common/problem/refusal';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { Access } from '../access.decorator';
import { AccessObservationsService } from '../access-observations.service';
import { AccessPolicyInterceptor } from '../access-policy.interceptor';

/**
 * A request its guards admitted is compared with what its route declares.
 * In `observe`, the default, nothing about the request changes.
 */
@Controller({ path: 'things', version: '1' })
class Things {
  @Get('mine')
  @Access.person()
  mine() {}

  @Get('open')
  @Access.public('a test route')
  open() {}

  @Get('bare')
  bare() {}
}

const sessionToken = { kind: 'user', userId: 'u1', tokenUse: 'session', scope: new Set() };
const accessToken = { ...sessionToken, tokenUse: 'access', clientId: 'app' };

function setup(mode?: string, record: jest.Mock = jest.fn()) {
  const settings = fakeSettings(mode === undefined ? {} : { ACCESS_POLICY_MODE: mode });
  const interceptor = new AccessPolicyInterceptor(settings, { record } as never);
  const run = async (handler: keyof Things, req: Record<string, unknown>) => {
    const context = {
      getType: () => 'http',
      getHandler: () => Things.prototype[handler],
      getClass: () => Things,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    return lastValueFrom(interceptor.intercept(context, { handle: () => of('handled') }));
  };
  return { run, record };
}

describe('the route declaration is compared with the caller', () => {
  it('a caller the declaration admits goes through, and is left on the request', async () => {
    const { run, record } = setup();
    const req: Record<string, unknown> = { user: sessionToken };
    await expect(run('mine', req)).resolves.toBe('handled');
    expect(req.principal).toMatchObject({ kind: 'person', credential: 'session-token' });
    expect(record).not.toHaveBeenCalled();
  });

  it('observe is the default: a caller the declaration would refuse goes through and is recorded', async () => {
    for (const mode of [undefined, 'observe', 'nonsense', '']) {
      const { run, record } = setup(mode);
      await expect(run('mine', { user: accessToken })).resolves.toBe('handled');
      expect(record).toHaveBeenCalledWith({
        route: 'GET /v1/things/mine',
        mode: 'observe',
        policy: 'person audience=auth',
        principal: 'person:access-token',
        clientId: 'app',
        reason: 'wrong_audience',
      });
    }
  });

  it('enforce refuses it with 403 access_policy_denied', async () => {
    const { run, record } = setup('enforce');
    await expect(run('mine', { user: accessToken })).rejects.toMatchObject({
      status: 403,
      response: { error: 'access_policy_denied', reason: 'wrong_audience' },
    });
    expect(record).toHaveBeenCalledTimes(1);
    await expect(run('mine', { user: sessionToken })).resolves.toBe('handled');
  });

  it('both refusals name their problem code and keep the members they always had', async () => {
    const denied: unknown = await setup('enforce')
      .run('mine', { user: accessToken })
      .catch((e: unknown) => e);
    expect(refusalMark(denied)).toEqual({ code: 'forbidden', reason: 'forbidden' });
    expect(problemDocument(denied)).toMatchObject({
      status: 403,
      body: {
        code: 'forbidden',
        statusCode: 403,
        error: 'access_policy_denied',
        message: 'This credential is not accepted on this route',
        reason: 'wrong_audience',
      },
    });

    const broken = {
      get user(): never {
        throw new Error('unreadable');
      },
    };
    const unchecked: unknown = await setup('enforce')
      .run('mine', broken)
      .catch((e: unknown) => e);
    expect(refusalMark(unchecked)).toEqual({ code: 'unavailable', reason: 'unavailable' });
    expect(problemDocument(unchecked)).toMatchObject({
      status: 503,
      body: {
        code: 'unavailable',
        statusCode: 503,
        error: 'access_policy_unavailable',
        message: 'Access to this route could not be checked; try again',
      },
    });
  });

  it('off looks at nothing', async () => {
    const { run, record } = setup('off');
    const req: Record<string, unknown> = { user: accessToken };
    await expect(run('mine', req)).resolves.toBe('handled');
    expect(record).not.toHaveBeenCalled();
    expect(req.principal).toBeUndefined();
  });

  it('an unguarded route and a route without a declaration are left alone in every mode', async () => {
    for (const mode of ['observe', 'enforce']) {
      const { run, record } = setup(mode);
      await expect(run('open', {})).resolves.toBe('handled');
      await expect(run('bare', {})).resolves.toBe('handled');
      expect(record).not.toHaveBeenCalled();
    }
  });

  it("a failure of the comparison is not the caller's in observe, and fails closed in enforce", async () => {
    const broken = {
      get user() {
        throw new Error('unreadable');
      },
    };
    await expect(setup('observe').run('mine', broken)).resolves.toBe('handled');
    await expect(setup('enforce').run('mine', broken)).rejects.toMatchObject({
      status: 503,
      response: { error: 'access_policy_unavailable' },
    });
    await expect(setup('enforce').run('open', broken)).resolves.toBe('handled');
  });

  it('a recorder that throws does not fail the request', async () => {
    const hashes = new Map<string, Map<string, number>>();
    const redis = {
      hashSize: jest.fn(async (k: string) => hashes.get(k)?.size ?? 0),
      hashIncrWithTtl: jest.fn(async () => {
        throw new Error('redis down');
      }),
      hashCounters: jest.fn(async () => ({})),
    };
    const observations = new AccessObservationsService(redis as never);
    const interceptor = setup(
      'observe',
      jest.fn((e) => observations.record(e)),
    );
    await expect(interceptor.run('mine', { user: accessToken })).resolves.toBe('handled');
  });
});

describe('what would have been refused is counted', () => {
  function store() {
    const hashes = new Map<string, Map<string, number>>();
    const ttl = new Map<string, number>();
    return {
      ttl,
      hashSize: async (k: string) => hashes.get(k)?.size ?? 0,
      hashIncrWithTtl: async (k: string, f: string, seconds: number) => {
        const h = hashes.get(k) ?? new Map<string, number>();
        h.set(f, (h.get(f) ?? 0) + 1);
        hashes.set(k, h);
        ttl.set(k, seconds);
      },
      hashCounters: async (k: string) => Object.fromEntries(hashes.get(k) ?? []),
    };
  }
  const event = {
    route: 'GET /v1/things/mine',
    mode: 'observe' as const,
    policy: 'person audience=auth',
    principal: 'person:access-token',
    clientId: 'app',
    reason: 'wrong_audience',
  };
  const flush = () => new Promise((r) => setImmediate(r));

  it('per day, route, kind of caller, client and reason, with a lifetime, and never the caller', async () => {
    const redis = store();
    const inc = jest.fn();
    const service = new AccessObservationsService(
      redis as never,
      {
        accessPolicyWouldDeny: { inc },
      } as never,
    );
    const day1 = new Date('2026-12-24T10:00:00Z');
    const day2 = new Date('2026-12-25T10:00:00Z');
    service.record(event, day1);
    service.record(event, day1);
    service.record({ ...event, clientId: 'other\n app' }, day2);
    service.record(event, day2);
    await flush();

    const rows = await service.wouldDeny(7, day2);
    expect(rows).toEqual([
      {
        route: event.route,
        principal: event.principal,
        client: 'app',
        reason: event.reason,
        count: 3,
        lastSeen: '2026-12-25',
      },
      {
        route: event.route,
        principal: event.principal,
        client: 'otherapp',
        reason: event.reason,
        count: 1,
        lastSeen: '2026-12-25',
      },
    ]);
    expect(await service.wouldDeny(1, day1)).toHaveLength(1);
    expect([...redis.ttl.values()].every((s) => s === 40 * 86_400)).toBe(true);
    expect(inc).toHaveBeenCalledWith({
      mode: 'observe',
      policy: 'person',
      principal: 'person:access-token',
      reason: 'wrong_audience',
    });
  });

  it('stops writing for a while after the store failed, and never throws', async () => {
    const hashIncrWithTtl = jest.fn(async () => {
      throw new Error('down');
    });
    const service = new AccessObservationsService({
      hashSize: async () => 0,
      hashIncrWithTtl,
      hashCounters: async () => ({}),
    } as never);
    const at = new Date('2026-12-25T10:00:00Z');
    service.record(event, at);
    await flush();
    service.record(event, new Date(at.getTime() + 1_000));
    await flush();
    expect(hashIncrWithTtl).toHaveBeenCalledTimes(1);
    service.record(event, new Date(at.getTime() + 31_000));
    await flush();
    expect(hashIncrWithTtl).toHaveBeenCalledTimes(2);
  });
});
