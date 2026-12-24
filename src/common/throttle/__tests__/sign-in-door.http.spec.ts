import 'reflect-metadata';
import {
  Body,
  Controller,
  HttpCode,
  INestApplication,
  InternalServerErrorException,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { clientIpMiddleware } from '../../client-ip';
import { RedisService } from '../../redis.service';
import { SettingsService } from '../../settings/settings.service';
import { fakeSettings } from '../../settings/settings.test-fixture';
import { SignInDoor } from '../sign-in-door.decorator';
import { DEVICE_COOKIE, SIGN_IN_DOOR } from '../sign-in-door.guard';
import { SIGN_IN_DOORS, SignInPressureService } from '../sign-in-pressure.service';
import { fakeThrottleRedis } from '../throttle.test-fixture';
import { AuthController } from '../../../auth/auth.controller';
import { OtpController } from '../../../auth/otp/otp.controller';
import { PasskeyController } from '../../../auth/passkey.controller';
import { WalletAuthController } from '../../../auth/wallet/wallet-auth.controller';
import { TelegramAuthController } from '../../../auth/telegram/telegram-auth.controller';

/**
 * The many-addresses mode over HTTP, with the real client-address resolution
 * in front: the app sits behind one trusted proxy (the loopback socket), which
 * appends the address it saw to X-Forwarded-For. Whatever the caller wrote
 * into that header itself sits to the left of it and is never the address.
 */
@Controller('door')
class DoorController {
  handled = 0;

  @Post('login')
  @SignInDoor('password')
  @HttpCode(200)
  login(@Body() body: { password?: string }) {
    this.handled += 1;
    if (body.password === 'crash') throw new InternalServerErrorException();
    if (body.password !== 'right') throw new UnauthorizedException('Invalid credentials');
    return { ok: true };
  }
}

async function buildApp(env: Record<string, string | undefined>) {
  const store = fakeThrottleRedis();
  const module = await Test.createTestingModule({
    controllers: [DoorController],
    providers: [
      SignInPressureService,
      { provide: SettingsService, useValue: fakeSettings(env) },
      { provide: RedisService, useValue: store.redis },
    ],
  }).compile();
  const app: INestApplication = module.createNestApplication();
  app.use(clientIpMiddleware());
  app.use(cookieParser());
  // One listening socket for the whole test: a server per request hangs up under load.
  await app.listen(0, '127.0.0.1');
  const login = (
    from: string,
    password: string,
    extra: { forged?: string; cookie?: string } = {},
  ) => {
    const call = request(app.getHttpServer())
      .post('/door/login')
      .set('X-Forwarded-For', extra.forged ? `${extra.forged}, ${from}` : from);
    if (extra.cookie) void call.set('Cookie', extra.cookie);
    return call.send({ password });
  };
  return { app, login, controller: module.get(DoorController), store };
}

const ON = {
  SIGNIN_MANY_ADDRESSES_ENABLED: 'true',
  SIGNIN_MANY_ADDRESSES_THRESHOLD: '3',
  SIGNIN_MANY_ADDRESSES_WINDOW: '10m',
};
const deviceCookieOf = (res: request.Response): string | undefined =>
  ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .find((c) => c.startsWith(`${DEVICE_COOKIE}=`));

describe('a sign-in route while its method refuses many addresses', () => {
  let ctx: Awaited<ReturnType<typeof buildApp>>;
  afterEach(() => ctx.app.close());

  it('answers 429 with Retry-After to a caller never seen before, without trying the credentials', async () => {
    ctx = await buildApp(ON);
    for (const n of [1, 2, 3]) await ctx.login(`198.51.100.${n}`, 'wrong').expect(401);
    const handled = ctx.controller.handled;

    const res = await ctx.login('203.0.113.9', 'right').expect(429);
    expect(res.body).toMatchObject({ error: 'signin_rate_limited' });
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(600);
    expect(ctx.controller.handled).toBe(handled);
    expect(deviceCookieOf(res)).toBeUndefined();
  });

  it('counts the address the proxy saw, not the ones a caller writes into X-Forwarded-For', async () => {
    ctx = await buildApp(ON);
    for (let n = 1; n <= 10; n++) {
      await ctx.login('198.51.100.1', 'wrong', { forged: `192.0.2.${n}` }).expect(401);
    }
    // One real address: the method is not held.
    await ctx.login('203.0.113.9', 'right').expect(200);
  });

  it('a forged header does not make a caller one that signed in before', async () => {
    ctx = await buildApp(ON);
    await ctx.login('192.0.2.44', 'right').expect(200);
    for (const n of [1, 2, 3]) await ctx.login(`198.51.100.${n}`, 'wrong').expect(401);
    await ctx.login('203.0.113.9', 'right', { forged: '192.0.2.44' }).expect(429);
  });

  it('lets through an address that signed in before', async () => {
    ctx = await buildApp(ON);
    await ctx.login('192.0.2.44', 'right').expect(200);
    for (const n of [1, 2, 3]) await ctx.login(`198.51.100.${n}`, 'wrong').expect(401);
    await ctx.login('192.0.2.44', 'right').expect(200);
    await ctx.login('203.0.113.9', 'right').expect(429);
  });

  it('lets through a browser that signed in before, from an address it never used', async () => {
    ctx = await buildApp(ON);
    const first = await ctx.login('192.0.2.44', 'right').expect(200);
    const cookie = deviceCookieOf(first);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/Path=\//);
    for (const n of [1, 2, 3]) await ctx.login(`198.51.100.${n}`, 'wrong').expect(401);

    await ctx.login('192.0.2.200', 'right', { cookie: cookie!.split(';')[0] }).expect(200);
    await ctx
      .login('192.0.2.201', 'right', { cookie: `${DEVICE_COOKIE}=${'A'.repeat(43)}` })
      .expect(429);
  });

  it('a device cookie from a refused attempt opens nothing', async () => {
    ctx = await buildApp(ON);
    const refused = await ctx.login('198.51.100.1', 'wrong').expect(401);
    const cookie = deviceCookieOf(refused)!.split(';')[0];
    for (const n of [2, 3]) await ctx.login(`198.51.100.${n}`, 'wrong').expect(401);
    await ctx.login('203.0.113.9', 'right', { cookie }).expect(429);
  });

  it('does not count a server error as a refused sign-in', async () => {
    ctx = await buildApp(ON);
    for (const n of [1, 2, 3]) await ctx.login(`198.51.100.${n}`, 'crash').expect(500);
    await ctx.login('203.0.113.9', 'right').expect(200);
  });

  it('off (the default): no caller is refused by it and no cookie is set', async () => {
    ctx = await buildApp({ SIGNIN_MANY_ADDRESSES_THRESHOLD: '3' });
    for (let n = 1; n <= 20; n++) await ctx.login(`198.51.100.${n}`, 'wrong').expect(401);
    const res = await ctx.login('203.0.113.9', 'right').expect(200);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['retry-after']).toBeUndefined();
  });

  it('Redis not answering: sign-in goes on as if the mode were off', async () => {
    ctx = await buildApp(ON);
    for (const n of [1, 2, 3]) await ctx.login(`198.51.100.${n}`, 'wrong').expect(401);
    ctx.store.down();
    await ctx.login('203.0.113.9', 'wrong').expect(401);
    await ctx.login('203.0.113.9', 'right').expect(200);
  });
});

describe('the sign-in routes that are counted', () => {
  const door = (ctrl: { prototype: object }, handler: string): unknown =>
    Reflect.getMetadata(SIGN_IN_DOOR, (ctrl.prototype as Record<string, object>)[handler]!);

  it('each completes one method, and every method has its route', () => {
    const doors = [
      door(AuthController, 'loginWithPassword'),
      door(OtpController, 'verifyLogin'),
      door(AuthController, 'verifyMagicLink'),
      door(PasskeyController, 'verifyAuthentication'),
      door(WalletAuthController, 'verify'),
      door(TelegramAuthController, 'webapp'),
    ];
    expect(doors).toEqual(['password', 'otp', 'magic_link', 'passkey', 'wallet', 'telegram']);
    expect([...doors].sort()).toEqual([...SIGN_IN_DOORS].sort());
  });

  it('routes that only ask for a code or a link are not sign-in attempts', () => {
    expect(door(AuthController, 'sendMagicLink')).toBeUndefined();
    expect(door(OtpController, 'requestLogin')).toBeUndefined();
  });
});
