import { Request } from 'express';
import { TokenEndpointThrottlerGuard } from '../token-throttler.guard';

type GuardWithTracker = { getTracker(req: Request): Promise<string> };

/**
 * Token-endpoint throttler tracker tests. We exercise the override
 * directly rather than spinning up the full ThrottlerGuard so the
 * tracker logic is testable without Nest DI.
 */
describe('TokenEndpointThrottlerGuard.getTracker', () => {
  function makeGuard(): GuardWithTracker {
    // ThrottlerGuard requires constructor args via DI; bypass by
    // constructing a bare object that just exposes getTracker.
    const guard = Object.create(TokenEndpointThrottlerGuard.prototype);
    return guard;
  }

  it('keys by client_id when grant_type is client_credentials', async () => {
    const guard = makeGuard();
    const req = {
      body: { grant_type: 'client_credentials', client_id: 'smart-chat-brain' },
      headers: {},
      ip: '10.0.0.1',
    } as unknown as Request;
    const key = await guard.getTracker(req);
    expect(key).toBe('oauth:token:cc:10.0.0.0/24:smart-chat-brain');
  });

  // The client_id is read before any secret is checked, so alone it must not
  // choose a bucket: a caller elsewhere naming a client cannot spend its budget.
  it('gives the same client_id a separate bucket per calling network', async () => {
    const guard = makeGuard();
    const from = (ip: string) =>
      guard.getTracker({
        body: { grant_type: 'client_credentials', client_id: 'inite-billing' },
        headers: {},
        ip,
      } as unknown as Request);
    expect(await from('198.51.100.9')).not.toBe(await from('203.0.113.7'));
    // One /64 is one caller, whatever address it picks inside it.
    expect(await from('2001:db8:1:2::1')).toBe(await from('2001:db8:1:2:ffff::9'));
  });

  it('falls back to IP for authorization_code grants', async () => {
    const guard = makeGuard();
    const req = {
      body: { grant_type: 'authorization_code', client_id: 'smart-chat' },
      headers: {},
      ip: '10.0.0.2',
    } as unknown as Request;
    const key = await guard.getTracker(req);
    expect(key).toBe('oauth:token:user:10.0.0.2');
  });

  it('falls back to IP when body is empty (probe / malformed)', async () => {
    const guard = makeGuard();
    const req = { body: {}, headers: {}, ip: '10.0.0.3' } as unknown as Request;
    const key = await guard.getTracker(req);
    expect(key).toBe('oauth:token:user:10.0.0.3');
  });

  it('falls back to IP when client_credentials body has no client_id', async () => {
    const guard = makeGuard();
    const req = {
      body: { grant_type: 'client_credentials' },
      headers: {},
      ip: '10.0.0.4',
    } as unknown as Request;
    const key = await guard.getTracker(req);
    expect(key).toBe('oauth:token:user:10.0.0.4');
  });

  // A caller-written X-Forwarded-For must not pick the bucket: rotating it
  // used to give every request a fresh limit. req.ip is set upstream by
  // clientIpMiddleware from trusted hops only.
  it('ignores a caller-written x-forwarded-for and keys on req.ip', async () => {
    const guard = makeGuard();
    const req = {
      body: {},
      headers: { 'x-forwarded-for': '203.0.113.1, 10.0.0.1' },
      ip: '10.0.0.1',
    } as unknown as Request;
    const key = await guard.getTracker(req);
    expect(key).toBe('oauth:token:user:10.0.0.1');
  });
});
