import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { RedisService } from '../common/redis.service';
import { subnetOf } from '../common/ip-subnet';

/** A user code lives 10 minutes; so does what we remember about it. */
const WINDOW_SECONDS = 600;
/** Wrong user codes one network may try in the window before it is locked out. */
export const MAX_USER_CODE_MISSES = 10;
/** Device requests one network may start in the window. */
export const MAX_DEVICE_REQUESTS = 30;

/**
 * Limits around the device flow's short code (RFC 8628 §5.1, §5.2), and the
 * one fact the approval screen needs that the device row does not hold: where
 * the request came from.
 *
 * - A user code is 8 letters of a 20-letter alphabet. That is only safe with
 *   a cap on guesses: ten wrong codes from one network (IPv4 /24, IPv6 /64)
 *   lock that network out of the lookup and the approval until the window
 *   ends. Counted on misses only, so someone typing their own code is never
 *   affected.
 * - One network may start a bounded number of device requests per window, so
 *   the pool of live codes a guess could hit stays small.
 * - The address that started a request is kept for the life of the code and
 *   shown to the person approving it: "this request came from 203.0.113.7"
 *   is how they notice it is not their own device.
 *
 * Addresses are the resolved client address (common/client-ip.ts), never a
 * header the caller wrote.
 */
@Injectable()
export class DeviceRequestGuard {
  constructor(private readonly redis: RedisService) {}

  private static network(ip: string): string {
    return subnetOf(ip) ?? ip;
  }

  private static tooMany(description: string): HttpException {
    return new HttpException({ error: 'slow_down', error_description: description }, HttpStatus.TOO_MANY_REQUESTS);
  }

  /** Count a new device request against its network; refuse past the cap. */
  async admitRequest(ip: string): Promise<void> {
    const count = await this.redis.incrWithTtl(`oauth:device:started:${DeviceRequestGuard.network(ip)}`, WINDOW_SECONDS);
    if (count > MAX_DEVICE_REQUESTS) {
      throw DeviceRequestGuard.tooMany('Too many device requests from this network; try again later');
    }
  }

  async rememberOrigin(userCode: string, ip: string): Promise<void> {
    await this.redis.set(`oauth:device:origin:${userCode}`, ip, WINDOW_SECONDS);
  }

  /** The address that started this request, or null when it is no longer known. */
  async originOf(userCode: string): Promise<string | null> {
    return this.redis.get(`oauth:device:origin:${userCode.trim().toUpperCase()}`);
  }

  /** Refuse a network that has already guessed too many codes. */
  async assertMayTry(ip: string): Promise<void> {
    const raw = await this.redis.get(this.missKey(ip));
    if (Number(raw ?? 0) >= MAX_USER_CODE_MISSES) {
      throw DeviceRequestGuard.tooMany('Too many wrong codes from this network; try again later');
    }
  }

  async noteMiss(ip: string): Promise<void> {
    await this.redis.incrWithTtl(this.missKey(ip), WINDOW_SECONDS);
  }

  private missKey(ip: string): string {
    return `oauth:device:miss:${DeviceRequestGuard.network(ip)}`;
  }
}
