import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { Request } from 'express';
import { clientIp } from '../common/client-ip';
import { networkOf } from '../common/ip-subnet';

/**
 * Throttler that keys per client_id when one is present in the body,
 * falling back to IP otherwise.
 *
 * Used by /oauth/revoke and /oauth/introspect — both endpoints
 * authenticate via client credentials in the body. If we keyed per-IP,
 * a vertical-backend fleet behind one load balancer would self-starve
 * across unrelated clients. Per-client isolates one misbehaving caller
 * and self-throttles a brute-force probe against a specific client_id.
 */
@Injectable()
export class ClientIdThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Request): Promise<string> {
    const body = req.body as Record<string, unknown> | undefined;
    const clientId =
      typeof body?.client_id === 'string' ? body.client_id : '';
    // The client_id is whatever the caller wrote, before any secret is
    // checked: on its own it would let anyone spend a named client's budget.
    // The bucket is the pair (network, client): a fleet behind one egress
    // still gets a bucket per client, and nobody elsewhere can fill it.
    const network = networkOf(clientIp(req));
    return clientId ? `oauth:client:${network}:${clientId}` : `oauth:ip:${network}`;
  }
}
