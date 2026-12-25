import type { SettingsService } from '../common/settings/settings.service';
import { durationSeconds } from '../common/duration';
import { isSelfRegisteredClientId } from './oauth-scopes.registry';

/**
 * How long a sign-in may be kept alive by refresh.
 *
 * Each rotation gives a refresh token another seven days, so without a
 * ceiling a grant never ends by age. The family's start (the sign-in, or for
 * rows older than migration 0040 the row itself) is copied by every rotation
 * and a rotation past the ceiling is refused: the person signs in again.
 *
 *  - REFRESH_ABSOLUTE_LIFETIME: the deployment's own (first-party) clients,
 *    90 days by default;
 *  - REFRESH_ABSOLUTE_LIFETIME_THIRD_PARTY: every other client, and every
 *    self-registered one whatever its row says, 30 days by default.
 */
export const REFRESH_ABSOLUTE_LIFETIME = 'REFRESH_ABSOLUTE_LIFETIME';
export const REFRESH_ABSOLUTE_LIFETIME_THIRD_PARTY = 'REFRESH_ABSOLUTE_LIFETIME_THIRD_PARTY';
const DAY = 86400;

export interface LifetimeClient {
  clientId: string;
  firstParty?: boolean | null;
  isPublic?: boolean | null;
}

export function absoluteLifetimeSeconds(
  settings: SettingsService | undefined,
  client: LifetimeClient | null | undefined,
): number {
  const firstParty = !!client && client.firstParty === true && !isSelfRegisteredClientId(client.clientId);
  const [key, fallback] = firstParty
    ? [REFRESH_ABSOLUTE_LIFETIME, 90 * DAY]
    : [REFRESH_ABSOLUTE_LIFETIME_THIRD_PARTY, 30 * DAY];
  const set = durationSeconds(settings?.value(key, '') ?? '');
  return set && set > 0 ? set : fallback;
}

export function familyStart(token: { familyStartedAt?: Date | null; createdAt?: Date | null }): Date {
  return token.familyStartedAt ?? token.createdAt ?? new Date();
}

/** When the family ends, whatever the single token's own expiry says. */
export function familyEnd(
  settings: SettingsService | undefined,
  client: LifetimeClient | null | undefined,
  start: Date,
): Date {
  return new Date(start.getTime() + absoluteLifetimeSeconds(settings, client) * 1000);
}

/**
 * The reuse grace hands the rotation's pair to whoever presents the rotated
 * token. A confidential client has authenticated by then; a public client
 * has not, so "the same client" means "anyone holding the old token". For a
 * public client (and when the client is not known) the replay is honoured
 * only from the address and user agent the rotation itself came from;
 * anything else is read as a replay outside the grace.
 */
export function replayFromSameDevice(
  client: LifetimeClient | null | undefined,
  rotation: { ip: string | null; userAgent: string | null } | null,
  now: { ip: string | null; userAgent: string | null },
): boolean {
  if (client && client.isPublic !== true) return true;
  if (!rotation?.ip || !now.ip) return false;
  return rotation.ip === now.ip && (rotation.userAgent ?? '') === (now.userAgent ?? '');
}

/** One refresh token's own life: seven days, cut at the end of its family. */
export function refreshTokenLife(family?: { startedAt: Date; endsAt: Date }): {
  expiresAt: Date;
  familyStartedAt: Date;
} {
  const sevenDays = new Date();
  sevenDays.setDate(sevenDays.getDate() + 7);
  if (!family) return { expiresAt: sevenDays, familyStartedAt: new Date() };
  return {
    expiresAt: family.endsAt < sevenDays ? family.endsAt : sevenDays,
    familyStartedAt: family.startedAt,
  };
}
