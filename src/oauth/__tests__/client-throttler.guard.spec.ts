import type { Request } from 'express';
import { ClientIdThrottlerGuard } from '../client-throttler.guard';

type GuardWithTracker = { getTracker(req: Request): Promise<string> };

/**
 * /introspect and /revoke read `client_id` from the body before the secret
 * is checked. Keyed on that alone, anyone could fill a named client's bucket
 * from anywhere. The bucket is the pair (calling network, client).
 */
describe('a caller-named client_id never selects a rate-limit bucket on its own', () => {
  const guard = Object.create(ClientIdThrottlerGuard.prototype) as GuardWithTracker;
  const tracker = (ip: string, clientId?: string) =>
    guard.getTracker({ ip, headers: {}, body: clientId ? { client_id: clientId } : {} } as unknown as Request);

  it('keeps a client named from another network out of its bucket', async () => {
    expect(await tracker('198.51.100.9', 'inite-billing')).not.toBe(await tracker('203.0.113.7', 'inite-billing'));
  });

  it('still gives each client behind one egress its own bucket', async () => {
    expect(await tracker('203.0.113.7', 'a')).not.toBe(await tracker('203.0.113.7', 'b'));
  });

  it('counts an IPv6 /64 and an IPv4 /24 as one caller', async () => {
    expect(await tracker('2001:db8:1:2::1')).toBe(await tracker('2001:db8:1:2:abcd::2'));
    expect(await tracker('203.0.113.7', 'a')).toBe(await tracker('203.0.113.200', 'a'));
  });

  it('ignores X-Forwarded-For', async () => {
    const req = { ip: '203.0.113.7', headers: { 'x-forwarded-for': '6.6.6.6' }, body: {} } as unknown as Request;
    expect(await guard.getTracker(req)).toBe('oauth:ip:203.0.113.0/24');
  });
});
