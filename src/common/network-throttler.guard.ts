import { isIP } from 'node:net';
import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { clientIp } from './client-ip';
import { subnetOf } from './ip-subnet';

/**
 * The bucket for the default rate limits: the resolved client address
 * (client-ip.ts, never a header the caller wrote), and for IPv6 its /64.
 * One IPv6 subscriber holds 2^64 addresses; counted per address, every limit
 * here would be one it could step around at will. IPv4 stays per address.
 */
export function defaultThrottleTracker(req: { ip?: unknown }): string {
  const ip = clientIp(req);
  return isIP(ip) === 6 ? (subnetOf(ip) ?? ip) : ip;
}

@Injectable()
export class NetworkThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    return defaultThrottleTracker(req);
  }
}
