// jose is ESM-only; JwksService imports it (see health.controller.spec.ts).
jest.mock('jose', () => ({ importSPKI: jest.fn(), exportJWK: jest.fn() }));

import { HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import type { DbHealthService } from '../db-health.service';
import type { JwksService } from '../jwks.service';
import { ReadinessController } from '../readiness.controller';
import {
  READINESS_CACHE_MS,
  READINESS_CHECK_TIMEOUT_MS,
  ReadinessService,
} from '../readiness.service';
import type { RedisService } from '../redis.service';
import type { AppSettingsStore } from '../settings/app-settings.store';

interface Deps {
  dbPing: jest.Mock;
  redisPing: jest.Mock;
  settingsLoaded: boolean;
  rs256: boolean;
  publishedKids: string[];
  jwtSecret?: string;
}

function build(over: Partial<Deps> = {}) {
  const deps: Deps = {
    dbPing: jest.fn().mockResolvedValue(undefined),
    redisPing: jest.fn().mockResolvedValue('PONG'),
    settingsLoaded: true,
    rs256: true,
    publishedKids: ['auth-rs256-key-1'],
    ...over,
  };
  const service = new ReadinessService(
    { ping: deps.dbPing } as unknown as DbHealthService,
    { ping: deps.redisPing } as unknown as RedisService,
    { hasLoaded: () => deps.settingsLoaded } as unknown as AppSettingsStore,
    {
      isRs256Enabled: () => deps.rs256,
      getActiveKid: () => 'auth-rs256-key-1',
      getJwks: () => ({ keys: deps.publishedKids.map((kid) => ({ kid })) }),
    } as unknown as JwksService,
    { get: (k: string) => (k === 'JWT_SECRET' ? deps.jwtSecret : undefined) } as unknown as ConfigService,
  );
  const controller = new ReadinessController(service);
  const res = { status: jest.fn() };
  const call = () => controller.ready(res as unknown as Response);
  return { deps, service, controller, res, call };
}

/**
 * GET /ready says whether the process can serve a request now: 200 only with
 * the database, Redis, the settings snapshot and the signing key in place and
 * no stop requested; otherwise 503 with the failing check named.
 */
describe('GET /ready answers 200 only when the service can serve', () => {
  afterEach(() => jest.useRealTimers());

  it('is 200 with every check passing', async () => {
    const { call, res } = build();
    const body = await call();
    expect(res.status).not.toHaveBeenCalled();
    expect(body.status).toBe('ok');
    expect(body.checks).toEqual({
      db: { ok: true },
      redis: { ok: true },
      settings: { ok: true },
      signing_key: { ok: true },
    });
    // The deploy workflow and the image smoke test look for this exact text.
    expect(JSON.stringify(body)).toContain('"status":"ok"');
  });

  const failing: Array<[string, Partial<Deps>]> = [
    ['db', { dbPing: jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432')) }],
    ['redis', { redisPing: jest.fn().mockRejectedValue(new Error('Connection is closed.')) }],
    ['redis', { redisPing: jest.fn().mockResolvedValue('NOT-PONG') }],
    ['settings', { settingsLoaded: false }],
    ['signing_key', { publishedKids: [] }],
    ['signing_key', { rs256: false, jwtSecret: undefined }],
  ];
  it.each(failing)('is 503 naming %s when that check fails', async (name, over) => {
    const { call, res } = build(over);
    const body = await call();
    expect(res.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(body.status).toBe('degraded');
    const failed = Object.entries(body.checks)
      .filter(([, check]) => !check.ok)
      .map(([check]) => check);
    expect(failed).toEqual([name]);
  });

  it('accepts the HS256 secret as the signing key outside RS256 mode', async () => {
    const { call } = build({ rs256: false, publishedKids: [], jwtSecret: 'dummy-secret' });
    expect((await call()).checks.signing_key).toEqual({ ok: true });
  });

  it('tells an anonymous caller which check failed and nothing else', async () => {
    const { call } = build({
      dbPing: jest.fn().mockRejectedValue(new Error('password authentication failed for user "auth"')),
    });
    const body = await call();
    expect(Object.keys(body).sort()).toEqual(['checks', 'status', 'timestamp']);
    for (const check of Object.values(body.checks)) expect(Object.keys(check)).toEqual(['ok']);
    expect(JSON.stringify(body)).not.toContain('password');
  });

  it('counts a dependency that does not answer in time as failed', async () => {
    jest.useFakeTimers();
    const { call, res } = build({ dbPing: jest.fn(() => new Promise(() => undefined)) });
    const pending = call();
    await jest.advanceTimersByTimeAsync(READINESS_CHECK_TIMEOUT_MS);
    const body = await pending;
    expect(res.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(body.checks.db).toEqual({ ok: false });
    expect(body.checks.redis).toEqual({ ok: true });
  });
});

describe('GET /ready is not a load amplifier', () => {
  afterEach(() => jest.useRealTimers());

  it('runs one round of checks for a burst of callers', async () => {
    const { call, deps } = build();
    await Promise.all(Array.from({ length: 50 }, call));
    await call();
    expect(deps.dbPing).toHaveBeenCalledTimes(1);
    expect(deps.redisPing).toHaveBeenCalledTimes(1);
  });

  it('checks again once the cached answer is older than its lifetime', async () => {
    jest.useFakeTimers();
    const { call, deps } = build();
    await call();
    jest.advanceTimersByTime(READINESS_CACHE_MS + 1);
    deps.dbPing.mockRejectedValue(new Error('down'));
    expect((await call()).status).toBe('degraded');
    expect(deps.dbPing).toHaveBeenCalledTimes(2);
  });
});

describe('GET /ready is 503 from the moment the process is told to stop', () => {
  it('answers shutting_down after the shutdown hook, without asking a dependency', async () => {
    const { call, res, service, deps } = build();
    expect((await call()).status).toBe('ok');
    service.onModuleDestroy();
    const body = await call();
    expect(res.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    // Not the cached "ok" from a moment ago.
    expect(body.status).toBe('shutting_down');
    expect(body.checks).toEqual({});
    expect(deps.dbPing).toHaveBeenCalledTimes(1);
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('turns unready on %s itself', async (signal) => {
    const { call, service } = build();
    const before = process.listenerCount(signal);
    service.onModuleInit();
    try {
      expect(service.isShuttingDown()).toBe(false);
      // Delivered to this service's listener only: the test runner keeps running.
      const listener = process.listeners(signal).slice(-1)[0] as () => void;
      listener();
      expect(service.isShuttingDown()).toBe(true);
      expect((await call()).status).toBe('shutting_down');
    } finally {
      service.onModuleDestroy();
    }
    expect(process.listenerCount(signal)).toBe(before);
  });

  it('listens with `once`, so the signal Nest re-raises after its hooks still ends the process', () => {
    const { service } = build();
    const once = jest.spyOn(process, 'once');
    service.onModuleInit();
    try {
      expect(once.mock.calls.map(([signal]) => signal)).toEqual(['SIGTERM', 'SIGINT']);
    } finally {
      service.onModuleDestroy();
      once.mockRestore();
    }
  });
});
