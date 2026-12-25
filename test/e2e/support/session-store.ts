import Redis from 'ioredis';
import { E2E_REDIS_HOST, E2E_REDIS_PASSWORD, E2E_REDIS_PORT } from './env';
import type { Visitor } from './http';

/**
 * Make a visitor's session look as if the sign-in happened `seconds` ago, by
 * moving the stamp in the session store back. The suite cannot wait a quarter
 * of an hour, and the limit is not shortened for it: the app runs with its
 * default.
 */
export async function ageSession(visitor: Visitor, seconds: number): Promise<void> {
  const id = visitor.sessionId();
  if (!id) throw new Error('the visitor has no session to age');
  const redis = new Redis({
    host: E2E_REDIS_HOST,
    port: Number(E2E_REDIS_PORT),
    password: E2E_REDIS_PASSWORD || undefined,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  try {
    await redis.connect();
    const key = `sess:${id}`;
    const raw = await redis.get(key);
    if (!raw) throw new Error('the session is not in the store');
    const session = JSON.parse(raw) as { authAt?: number };
    session.authAt = Date.now() - seconds * 1000;
    await redis.set(key, JSON.stringify(session), 'KEEPTTL');
  } finally {
    redis.disconnect();
  }
}

/** Run `read` against the Redis the application keeps its sessions in. */
export async function withSessionStore<T>(read: (redis: Redis) => Promise<T>): Promise<T> {
  const redis = new Redis({
    host: E2E_REDIS_HOST,
    port: Number(E2E_REDIS_PORT),
    password: E2E_REDIS_PASSWORD || undefined,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  try {
    await redis.connect();
    return await read(redis);
  } finally {
    redis.disconnect();
  }
}

/** Every session key in the store, with the seconds it has left (-1: no expiry). */
export function sessionKeys(): Promise<Map<string, number>> {
  return withSessionStore(async (redis) => {
    const keys = await redis.keys('sess:*');
    const found = new Map<string, number>();
    for (const key of keys) found.set(key, await redis.ttl(key));
    return found;
  });
}
