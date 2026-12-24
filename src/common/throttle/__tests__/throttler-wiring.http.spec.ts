import * as fs from 'node:fs';
import * as path from 'node:path';
import { Controller, Get, Global, INestApplication, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { clientIpMiddleware } from '../../client-ip';
import { NetworkThrottlerGuard } from '../../network-throttler.guard';
import { RedisService } from '../../redis.service';
import { RedisThrottlerStorage } from '../redis-throttler.storage';
import { THROTTLER_OPTIONS } from '../throttler-options';
import { fakeThrottleRedis } from '../throttle.test-fixture';

/**
 * The application's own throttler configuration (the one AppModule imports),
 * with the global guard, over one Redis: a route's `@Throttle` limit is the
 * same limit after a restart and on a second instance.
 */
@Controller('limited')
class LimitedController {
  @Get()
  @Throttle({ default: { limit: 2, ttl: 60000 } })
  get() {
    return { ok: true };
  }
}

async function instance(redis: RedisService): Promise<INestApplication> {
  @Global()
  @Module({
    providers: [{ provide: RedisService, useValue: redis }, RedisThrottlerStorage],
    exports: [RedisThrottlerStorage],
  })
  class StoreModule {}

  const module = await Test.createTestingModule({
    imports: [StoreModule, ThrottlerModule.forRootAsync(THROTTLER_OPTIONS)],
    controllers: [LimitedController],
    providers: [{ provide: APP_GUARD, useClass: NetworkThrottlerGuard }],
  }).compile();
  const app = module.createNestApplication();
  app.use(clientIpMiddleware());
  // One listening socket for the whole test: a server per request hangs up under load.
  await app.listen(0, '127.0.0.1');
  return app;
}
// The loopback socket is the trusted proxy; it appended the address it saw.
const from = (app: INestApplication, address: string) =>
  request(app.getHttpServer()).get('/limited').set('X-Forwarded-For', address);

describe('a route limit over the application’s throttler configuration', () => {
  // AppModule validates the whole environment on import, so it is read, not loaded.
  it('is what AppModule imports, and AppModule configures no other store', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../app.module.ts'), 'utf8');
    expect(source).toContain('ThrottlerModule.forRootAsync(THROTTLER_OPTIONS)');
    expect(source).not.toMatch(/ThrottlerModule\.forRoot\(/);
    expect(THROTTLER_OPTIONS.inject).toEqual([RedisThrottlerStorage]);
  });

  it('survives a restart: the third request is refused by the new process', async () => {
    const store = fakeThrottleRedis(Date.now());
    const before = await instance(store.redis);
    await from(before, '203.0.113.7').expect(200);
    await from(before, '203.0.113.7').expect(200);
    await before.close();

    const after = await instance(store.redis);
    const res = await from(after, '203.0.113.7').expect(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    // Another caller has its own budget.
    await from(after, '203.0.113.8').expect(200);
    await after.close();
  });

  it('holds across instances: two of them give one caller one budget', async () => {
    const store = fakeThrottleRedis(Date.now());
    const a = await instance(store.redis);
    const b = await instance(store.redis);
    await from(a, '203.0.113.7').expect(200);
    await from(b, '203.0.113.7').expect(200);
    await from(a, '203.0.113.7').expect(429);
    await from(b, '203.0.113.7').expect(429);
    await a.close();
    await b.close();
  });

  it('counts an IPv6 /64 as one caller, and ignores an address the caller wrote itself', async () => {
    const store = fakeThrottleRedis(Date.now());
    const app = await instance(store.redis);
    await from(app, '2001:db8:1:2::1').expect(200);
    await from(app, '2001:db8:1:2:ffff::9').expect(200);
    await from(app, '2001:db8:1:2:abcd::5').expect(429);
    // A forged first entry does not buy a new budget.
    await from(app, '192.0.2.1, 2001:db8:1:2::77').expect(429);
    await from(app, '2001:db8:1:3::1').expect(200);
    await app.close();
  });

  it('Redis not answering: the limit still applies, counted by the process', async () => {
    const store = fakeThrottleRedis(Date.now());
    store.down();
    const app = await instance(store.redis);
    await from(app, '203.0.113.7').expect(200);
    await from(app, '203.0.113.7').expect(200);
    await from(app, '203.0.113.7').expect(429);
    await app.close();
  });
});
