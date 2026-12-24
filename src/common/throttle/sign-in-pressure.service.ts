import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../redis.service';
import { SettingsService } from '../settings/settings.service';
import { settingDef } from '../settings/settings.registry';
import {
  SIGNIN_MANY_ADDRESSES_ENABLED,
  SIGNIN_MANY_ADDRESSES_THRESHOLD,
  SIGNIN_MANY_ADDRESSES_WINDOW,
} from '../settings/sign-in-pressure-settings';
import { durationSeconds } from '../../oauth/token-expiry';

/** The sign-in methods that are counted, each on its own. */
export const SIGN_IN_DOORS = [
  'password',
  'otp',
  'magic_link',
  'passkey',
  'wallet',
  'telegram',
] as const;
export type SignInDoorName = (typeof SIGN_IN_DOORS)[number];

/** Who is at the door: the resolved address bucket, and the device cookie if the browser sent one. */
export interface SignInCaller {
  /** network-throttler.guard.ts `defaultThrottleTracker`: the address, IPv6 as its /64; `unknown` when unreadable. */
  address: string;
  deviceId?: string | null;
}

/** How long a successful sign-in keeps its address and device known. */
const KNOWN_TTL_SECONDS = 30 * 24 * 3600;
/** At most one log line per door in this many seconds while a door is over its threshold. */
const LOG_EVERY_SECONDS = 60;

const addressesKey = (door: SignInDoorName): string => `signin:door:${door}:addresses`;
const refusalsKey = (door: SignInDoorName): string => `signin:door:${door}:refusals`;
const knownAddressKey = (address: string): string => `signin:known:address:${address}`;
const knownDeviceKey = (deviceId: string): string =>
  `signin:known:device:${createHash('sha256').update(deviceId).digest('hex')}`;

/**
 * One counter per sign-in method for everyone together: the distinct
 * addresses whose attempts the method refused in a sliding window.
 *
 * Every other limit keys on something the caller is: one address, one
 * network, one account, one client. Attempts spread over many addresses, a
 * few from each, stay under all of them, and the only place they add up is
 * the method itself. A plain ceiling on the method would let whoever fills
 * it lock everyone out, so the counter holds only callers the method has
 * never seen sign in: an address or a device that signed in successfully in
 * the last 30 days goes through.
 *
 * The count is always kept and, past the threshold, logged. Refusing by it
 * is a runtime switch, off by default (settings/sign-in-pressure-settings.ts).
 *
 * Redis failing never refuses a sign-in here: every method below answers
 * "not held" or does nothing (fail open). The limits that key on the caller
 * still apply, from process memory (throttle/redis-throttler.storage.ts).
 */
@Injectable()
export class SignInPressureService {
  private readonly logger = new Logger(SignInPressureService.name);

  constructor(
    private readonly settings: SettingsService,
    private readonly redis: RedisService,
  ) {}

  /** The switch, the threshold and the window, read on every call. */
  config(): { enabled: boolean; threshold: number; windowSeconds: number } {
    const raw = this.settings.value(SIGNIN_MANY_ADDRESSES_THRESHOLD).trim();
    const fallback = Number(settingDef(SIGNIN_MANY_ADDRESSES_THRESHOLD)?.default ?? 50);
    return {
      enabled: this.settings.flag(SIGNIN_MANY_ADDRESSES_ENABLED),
      threshold: /^[1-9]\d*$/.test(raw) ? Number(raw) : fallback,
      windowSeconds:
        durationSeconds(this.settings.value(SIGNIN_MANY_ADDRESSES_WINDOW)) ||
        durationSeconds(settingDef(SIGNIN_MANY_ADDRESSES_WINDOW)?.default ?? '') ||
        600,
    };
  }

  enabled(): boolean {
    return this.settings.flag(SIGNIN_MANY_ADDRESSES_ENABLED);
  }

  /**
   * Is this caller held at this door? Null when not; otherwise the seconds
   * until the door's count falls under the threshold if nothing more is
   * refused (the Retry-After).
   */
  async heldFor(door: SignInDoorName, caller: SignInCaller): Promise<number | null> {
    const { enabled, threshold, windowSeconds } = this.config();
    if (!enabled) return null;
    try {
      const at = { nowMs: Date.now(), windowMs: windowSeconds * 1000 };
      const count = await this.redis.slidingCount(addressesKey(door), at);
      if (count < threshold) return null;
      if (await this.isKnown(caller)) return null;
      // The address whose leaving the window brings the count under the threshold.
      const seenAtMs = await this.redis.slidingSeenAt(addressesKey(door), count - threshold);
      const leftMs = seenAtMs === null ? at.windowMs : seenAtMs + at.windowMs - at.nowMs;
      return Math.min(Math.max(Math.ceil(leftMs / 1000), 1), windowSeconds);
    } catch (err) {
      this.storeUnavailable('held', err);
      return null;
    }
  }

  /** A sign-in attempt this door refused. Never throws. */
  async recordRefusal(door: SignInDoorName, caller: SignInCaller): Promise<void> {
    // One shared bucket for every caller whose address cannot be read would
    // count them all as one address; they are not counted.
    if (caller.address === 'unknown') return;
    const { enabled, threshold, windowSeconds } = this.config();
    try {
      const at = { nowMs: Date.now(), windowMs: windowSeconds * 1000 };
      const distinctAddresses = await this.redis.slidingAdd(addressesKey(door), caller.address, at);
      const refusals = await this.redis.incrWithTtl(refusalsKey(door), windowSeconds);
      if (distinctAddresses < threshold) return;
      if (!(await this.redis.setIfAbsent(`signin:door:${door}:logged`, '1', LOG_EVERY_SECONDS)))
        return;
      // Stable event name: to be moved onto the security-event catalogue.
      this.logger.warn(
        JSON.stringify({
          event: 'rate_limit.door_pressure',
          door,
          distinctAddresses,
          refusals,
          threshold,
          windowSeconds,
          enforced: enabled,
        }),
      );
    } catch (err) {
      this.storeUnavailable('record_refusal', err);
    }
  }

  /** A sign-in this door completed: its address and device are known from here on. Never throws. */
  async recordSuccess(caller: SignInCaller): Promise<void> {
    try {
      if (caller.address !== 'unknown') {
        await this.redis.set(knownAddressKey(caller.address), '1', KNOWN_TTL_SECONDS);
      }
      if (caller.deviceId)
        await this.redis.set(knownDeviceKey(caller.deviceId), '1', KNOWN_TTL_SECONDS);
    } catch (err) {
      this.storeUnavailable('record_success', err);
    }
  }

  private async isKnown(caller: SignInCaller): Promise<boolean> {
    if (caller.address !== 'unknown' && (await this.redis.exists(knownAddressKey(caller.address))))
      return true;
    return !!caller.deviceId && (await this.redis.exists(knownDeviceKey(caller.deviceId)));
  }

  private storeUnavailable(step: string, err: unknown): void {
    this.logger.warn(
      JSON.stringify({
        event: 'rate_limit.store_unavailable',
        fallback: 'open',
        step: `sign_in_pressure.${step}`,
        error: err instanceof Error ? err.message : 'unknown',
      }),
    );
  }
}
