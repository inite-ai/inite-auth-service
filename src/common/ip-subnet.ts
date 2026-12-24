import { isIP } from 'node:net';
import { normalizeIp } from './client-ip';

/** An IPv4 tail (`1.2.3.4`) as the two 16-bit groups it stands for. */
function v4Groups(part: string): string[] {
  const [a = 0, b = 0, c = 0, d = 0] = part.split('.').map(Number);
  return [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
}

function groups(side: string | undefined): string[] {
  if (!side) return [];
  return side.split(':').flatMap((g) => (g.includes('.') ? v4Groups(g) : [g]));
}

/** The first four 16-bit groups of an IPv6 address (`::` expanded). */
function v6Prefix(ip: string): string {
  const [head, tail] = ip.split('::');
  const left = groups(head);
  const right = ip.includes('::') ? groups(tail) : [];
  const zeros = Array.from({ length: Math.max(0, 8 - left.length - right.length) }, () => '0');
  return [...left, ...zeros, ...right]
    .slice(0, 4)
    .map((g) => (parseInt(g, 16) || 0).toString(16))
    .join(':');
}

/**
 * The network an address is counted in: its /24 for IPv4, its /64 for IPv6.
 *
 * A per-address limit is passed by changing the address, and that is cheap
 * inside one allocation: a hosting customer or a home IPv6 line holds a whole
 * /64, and a small VPN pool sits in one /24. The network is what a single
 * caller cannot leave so easily. Null for anything that is not an address
 * (`unknown`), which the callers treat as "do not count".
 */
export function subnetOf(raw: string | undefined | null): string | null {
  const ip = normalizeIp(raw?.split('%')[0]);
  if (!ip) return null;
  if (isIP(ip) === 4) return `${ip.split('.').slice(0, 3).join('.')}.0/24`;
  return `${v6Prefix(ip)}::/64`;
}

/** The bucket key for an address: its network, or the raw value when it is not an address. */
export function networkOf(ip: string): string {
  return subnetOf(ip) ?? ip;
}
