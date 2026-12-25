import { SESSION_MAX_AGE_MS } from '../../src/common/session-cookie';
import { closeDb } from './support/db';
import { authorizeQuery, pkce, registerPublicClient, signedInPerson } from './support/flows';
import { Visitor } from './support/http';
import { sessionKeys } from './support/session-store';

afterAll(closeDb);

const SESSION_LIFETIME_SECONDS = SESSION_MAX_AGE_MS / 1000;

/**
 * What the session store holds. A key is written only for a browser that has
 * something to remember (a sign-in, a started sign-up), every key expires
 * with the session cookie at the latest, and signing out removes it.
 */
describe('session keys in Redis', () => {
  it('a caller who is not signed in leaves no session key behind', async () => {
    const clientId = await registerPublicClient(new Visitor());
    const before = await sessionKeys();

    const PUBLIC_PATHS = [
      '/health',
      '/.well-known/openid-configuration',
      '/.well-known/jwks.json',
      '/v1/oauth/userinfo',
      '/v1/auth/session',
    ];
    for (let i = 0; i < 5; i++) {
      const visitor = new Visitor();
      for (const path of PUBLIC_PATHS) await visitor.get(path);
      // The start of every sign-in: sent on to the login page, not yet anyone.
      const start = await visitor.get('/v1/oauth/authorize', {
        query: authorizeQuery(clientId, pkce()),
      });
      expect(start.location?.pathname).toBe('/login');
      expect(visitor.sessionId()).toBeNull();
    }

    const after = await sessionKeys();
    expect([...after.keys()].filter((key) => !before.has(key))).toEqual([]);
  });

  it('a sign-in stores one key that expires within the session lifetime', async () => {
    const visitor = new Visitor();
    await signedInPerson(visitor);
    const id = visitor.sessionId();
    expect(id).not.toBeNull();

    const keys = await sessionKeys();
    const ttl = keys.get(`sess:${id}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(SESSION_LIFETIME_SECONDS);
  });

  it('no session key in the store is without an expiry', async () => {
    await signedInPerson(new Visitor());
    const keys = await sessionKeys();
    expect(keys.size).toBeGreaterThan(0);
    for (const [key, ttl] of keys) {
      expect([key.slice(0, 5), ttl > 0 && ttl <= SESSION_LIFETIME_SECONDS]).toEqual(['sess:', true]);
    }
  });

  it('using the session does not push its expiry past the session lifetime', async () => {
    const visitor = new Visitor();
    await signedInPerson(visitor);
    await visitor.get('/v1/auth/session');
    const ttl = (await sessionKeys()).get(`sess:${visitor.sessionId()}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(SESSION_LIFETIME_SECONDS);
  });

  it('signing out removes the key', async () => {
    const visitor = new Visitor();
    await signedInPerson(visitor);
    const key = `sess:${visitor.sessionId()}`;
    expect((await sessionKeys()).has(key)).toBe(true);

    await visitor.get('/v1/oauth/logout');

    expect((await sessionKeys()).has(key)).toBe(false);
  });
});
