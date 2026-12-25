import Redis from 'ioredis';
import { closeDb } from './support/db';
import { E2E_REDIS_HOST, E2E_REDIS_PASSWORD, E2E_REDIS_PORT } from './support/env';
import { signedInPerson } from './support/flows';
import { Visitor } from './support/http';

const redis = new Redis({
  host: E2E_REDIS_HOST,
  port: Number(E2E_REDIS_PORT),
  password: E2E_REDIS_PASSWORD || undefined,
  lazyConnect: true,
});

afterAll(async () => {
  await redis.quit();
  await closeDb();
});

const today = (): string => `access-policy:would-deny:${new Date().toISOString().slice(0, 10)}`;

/**
 * Every admitted request is compared with what its route declares
 * (ACCESS_POLICY_MODE, `observe` unless an operator says otherwise). Guards
 * and declarations agree, so ordinary use records nothing and is answered
 * exactly as before.
 */
describe('route declarations are compared with the caller, in observe mode', () => {
  it('a person using their own account is answered as before and nothing is recorded', async () => {
    await redis.connect();
    const before = await redis.hlen(today());
    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const bearer = who.accessToken;

    for (const path of [
      '/v1/auth/identity/me',
      '/v1/auth/session/active',
      '/v1/auth/passkey/list',
      '/v1/oauth/userinfo',
    ]) {
      expect((await visitor.get(path, { bearer })).status).toBe(200);
    }
    // The browser session alone, where a route takes it.
    expect((await visitor.get('/v1/oauth/consents')).status).toBe(200);
    // Public routes, with and without a credential.
    expect((await visitor.get('/.well-known/openid-configuration', { bearer })).status).toBe(200);
    expect((await new Visitor().get('/health')).status).toBe(200);

    expect(await redis.hlen(today())).toBe(before);
  });

  it('what would be refused is for platform operators to read', async () => {
    const stranger = await new Visitor().get('/v1/admin/access/would-deny');
    expect(stranger.status).toBe(401);

    const visitor = new Visitor();
    const who = await signedInPerson(visitor);
    const ordinary = await visitor.get('/v1/admin/access/would-deny', { bearer: who.accessToken });
    expect(ordinary.status).toBe(403);
  });
});
