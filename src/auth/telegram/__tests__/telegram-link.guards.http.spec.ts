import { INestApplication, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { AuthService } from '../../auth.service';
import { JwtStrategy } from '../../strategies/jwt.strategy';
import { JwksService } from '../../../common/jwks.service';
import { SettingsService } from '../../../common/settings/settings.service';
import { fakeSettings } from '../../../common/settings/settings.test-fixture';
import { DpopRequestService } from '../../../oauth/dpop-request.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { TelegramAuthService } from '../telegram-auth.service';
import { TelegramLinkController } from '../telegram-link.controller';
import { TelegramLinkService } from '../telegram-link.service';

/**
 * Who gets through the guards of the Telegram link routes, over HTTP, with
 * the real JwtStrategy, JwtAuthGuard and RecentAuthGuard. The other specs
 * call the controller's methods directly and never pass a guard.
 */
const SECRET = 'telegram-link-guards-test-secret';
const ISSUER = 'http://localhost:3002';
const MINUTE = 60_000;

describe('the Telegram link routes admit the signed-in person, recently signed in, and nobody else', () => {
  let app: INestApplication;
  let base: string;
  /** The browser session the next request arrives with, as the session middleware would load it. */
  let session: { userId?: string; authAt?: number } | undefined;
  const links = {
    redeem: jest.fn(async () => ({
      telegram: { id: '424242', username: 'ana_s', firstName: 'Ana' },
      outcome: 'created',
    })),
    unlink: jest.fn(async () => ({ removed: 1 })),
  };
  const jwt = new JwtService({ secret: SECRET, signOptions: { issuer: ISSUER } });
  const token = (claims: Record<string, unknown>) => jwt.sign(claims, { expiresIn: 300 });

  /** This server's own token of a sign-in: what its account pages hold. */
  const own = (userId: string, extra: Record<string, unknown> = {}) =>
    token({ sub: `did:key:${userId}`, userId, aud: ISSUER, token_use: 'session', ...extra });
  /** An access token of the same person, issued to a product. */
  const product = (userId: string, aud: string) =>
    token({
      sub: `did:key:${userId}`,
      userId,
      client_id: 'inite-shop',
      aud,
      scope: 'openid telegram:link',
    });
  /** A client_credentials token holding the scope the removed import route asked for. */
  const machine = () =>
    token({
      sub: 'inite-shop',
      client_id: 'inite-shop',
      token_use: 'client',
      scope: 'telegram:link',
    });

  beforeAll(async () => {
    const known = new Map<unknown, unknown>([
      [
        ConfigService,
        {
          get: (k: string, d?: string) =>
            k === 'JWT_SECRET' ? SECRET : k === 'NODE_ENV' ? 'test' : d,
        },
      ],
      [JwksService, {}],
      [DpopRequestService, new (DpopRequestService as unknown as new () => DpopRequestService)()],
      [SettingsService, fakeSettings({})],
      [
        AuthService,
        {
          validateUser: (id: string) => ({ id, did: `did:key:${id}`, email: null, metadata: null }),
        },
      ],
      // The first-party client the product's token names: the token is still not Auth's own.
      [
        PrismaService,
        {
          oAuthClient: {
            findUnique: () => ({ clientId: 'inite-shop', active: true, firstParty: true }),
          },
        },
      ],
      [TelegramAuthService, { assertEnabled: () => undefined }],
      [TelegramLinkService, links],
    ]);
    const moduleRef = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [TelegramLinkController],
      providers: [JwtStrategy],
    })
      .useMocker((t) => known.get(t) ?? {})
      .compile();
    app = moduleRef.createNestApplication();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as unknown as { session?: unknown }).session = session;
      next();
    });
    app.enableVersioning({ type: VersioningType.URI });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    session = undefined;
    jest.clearAllMocks();
  });

  const post = (path: string, bearer?: string) => {
    const call = request(base)
      .post(`/v1/auth/telegram/${path}`)
      .send({ ticket: 't'.repeat(43) });
    return bearer ? call.set('Authorization', `Bearer ${bearer}`) : call;
  };
  const untouched = () => {
    expect(links.redeem).not.toHaveBeenCalled();
    expect(links.unlink).not.toHaveBeenCalled();
  };
  const fresh = (userId: string) => ({ userId, authAt: Date.now() - MINUTE });

  describe.each(['link', 'unlink'])('POST /v1/auth/telegram/%s', (path) => {
    it('refuses a call with no token', async () => {
      session = fresh('u1');
      expect((await post(path)).status).toBe(401);
      untouched();
    });

    it('refuses a machine token, whatever its scope', async () => {
      session = fresh('u1');
      expect((await post(path, machine())).status).toBe(401);
      untouched();
    });

    it.each([
      ['the product', 'inite-shop'],
      ['this server (resource=<issuer>)', ISSUER],
    ])("refuses the person's access token issued to a product for %s", async (_name, aud) => {
      session = fresh('u1');
      expect((await post(path, product('u1', aud))).status).toBe(401);
      untouched();
    });

    it("refuses the person's own token when the sign-in is not recent, saying how to answer", async () => {
      for (const stale of [
        undefined,
        {},
        { userId: 'u1' },
        { userId: 'u1', authAt: Date.now() - 16 * MINUTE },
      ]) {
        session = stale;
        const res = await post(path, own('u1'));
        expect(res.status).toBe(401);
        expect(res.body).toMatchObject({ error: 'insufficient_user_authentication', max_age: 900 });
        expect(res.headers['www-authenticate']).toContain('insufficient_user_authentication');
      }
      untouched();
    });

    it("does not take another account's recent session for this person's", async () => {
      session = fresh('u2');
      expect((await post(path, own('u1'))).status).toBe(401);
      untouched();
    });

    it("admits the person's own token with a recent sign-in, and acts for that person", async () => {
      session = fresh('u1');
      const res = await post(path, own('u1'));
      expect(res.status).toBe(200);
      const called = path === 'link' ? links.redeem : links.unlink;
      expect(called).toHaveBeenCalledTimes(1);
      expect((called.mock.calls[0] as unknown[]).includes('u1')).toBe(true);
    });
  });

  it('the import route is gone', async () => {
    session = fresh('u1');
    for (const bearer of [machine(), own('u1')]) {
      const res = await request(base)
        .post('/v1/auth/telegram/identities/import')
        .set('Authorization', `Bearer ${bearer}`)
        .send({ links: [{ user: 'did:key:u1', telegram_id: '424242' }] });
      expect(res.status).toBe(404);
    }
  });
});
