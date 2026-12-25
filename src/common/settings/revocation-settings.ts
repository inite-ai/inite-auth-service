import { durationSeconds } from '../duration';
import type { SettingDef } from './settings.registry';

/**
 * How fast a disabled account, ended sessions and a suspended client stop
 * working at the resource servers (revocation/revocation-feed.ts). The two
 * durations travel in every answer of the feed, so a product has nothing to
 * configure.
 */
export const REVOCATION_FEED_POLL = 'REVOCATION_FEED_POLL';
export const REVOCATION_FEED_FAIL_CLOSED_AFTER = 'REVOCATION_FEED_FAIL_CLOSED_AFTER';
export const REVOCATION_FEED_REQUIRES_CLIENT = 'REVOCATION_FEED_REQUIRES_CLIENT';

export const REVOCATION_SETTINGS: readonly SettingDef[] = [
  {
    key: REVOCATION_FEED_POLL,
    type: 'duration',
    group: 'Tokens',
    label: 'Revocation feed: how often a resource server asks',
    description:
      'A resource server refreshes its copy of the revocation list this often, so a disabled ' +
      'account, ended sessions or a suspended client stop working everywhere within about twice ' +
      'this value. At most 10s.',
    default: '5s',
    maxSeconds: 10,
  },
  {
    key: REVOCATION_FEED_FAIL_CLOSED_AFTER,
    type: 'duration',
    group: 'Tokens',
    label: 'Revocation feed: how long a reader that cannot ask keeps admitting',
    description:
      'A resource server that cannot reach the feed goes on admitting tokens and reports it. ' +
      'Past this long without an answer, the places that must not guess (an operator session, ' +
      'money) refuse until the feed answers again; everything else stays open. At most 10m.',
    default: '60s',
    maxSeconds: 600,
  },
  {
    key: REVOCATION_FEED_REQUIRES_CLIENT,
    type: 'flag',
    group: 'Tokens',
    label: 'Revocation feed: only for a client that authenticates',
    description:
      'Off: the feed is read like the JWKS, by anyone; its entries are hashes and name nobody. ' +
      'On: a reader sends its client id and secret (HTTP Basic), and a reader without them is ' +
      'refused, so turn it on only once every resource server has a confidential client.',
  },
];

interface Reads {
  value(key: string, fallback?: string): string;
}

function seconds(
  settings: Reads | undefined,
  key: string,
  bounds: { fallback: number; max: number },
): number {
  const read = durationSeconds(settings?.value(key, '') ?? '');
  return read && read > 0 ? Math.min(read, bounds.max) : bounds.fallback;
}

export function revocationPollSeconds(settings: Reads | undefined): number {
  return seconds(settings, REVOCATION_FEED_POLL, { fallback: 5, max: 10 });
}

export function revocationFailClosedAfterSeconds(settings: Reads | undefined): number {
  return seconds(settings, REVOCATION_FEED_FAIL_CLOSED_AFTER, { fallback: 60, max: 600 });
}
