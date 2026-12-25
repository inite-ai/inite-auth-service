import { baseUrl } from './support/env';

/** A probe as an orchestrator makes it: straight to the application, no cookies. */
async function probe(path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(new URL(path, baseUrl()));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('liveness and readiness against a real Postgres and Redis', () => {
  it('GET /health is 200 and names the service', async () => {
    const { status, body } = await probe('/health');
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'ok', service: 'inite-auth-service' });
    expect(typeof body.version).toBe('string');
  });

  it('GET /ready is 200 with every check passing', async () => {
    const { status, body } = await probe('/ready');
    expect(status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.checks).toEqual({
      db: { ok: true },
      redis: { ok: true },
      settings: { ok: true },
      signing_key: { ok: true },
    });
  });

  it('GET /ready is not cached by an intermediary', async () => {
    const res = await fetch(new URL('/ready', baseUrl()));
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
