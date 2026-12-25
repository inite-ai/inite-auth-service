/**
 * The relay half of `safeFetch` (./safe-fetch.ts): a fetch that leaves through
 * an HTTP CONNECT proxy, so the far end sees the relay's address and not this
 * server's.
 *
 * The name is still resolved and checked HERE, and the tunnel is asked for the
 * checked ADDRESS, not the name: the relay cannot be made to resolve a name
 * to a private address on its own network. TLS then runs through the tunnel
 * against the original host name, so the certificate is verified as on a
 * direct connection. A relay that is set and cannot be used fails the fetch;
 * nothing falls back to a direct connection.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import type dns from 'node:dns';
import { BlockedFetch, isBlockedAddress } from './safe-fetch-address';

type Resolve = (hostname: string) => Promise<dns.LookupAddress[]>;

/** The proxy URL, or a refusal: only http(s)://[user:pass@]host[:port]. */
function relayOf(proxy: string): URL {
  let p: URL;
  try {
    p = new URL(proxy);
  } catch {
    throw new BlockedFetch('proxy', 'the fetch relay is not a URL');
  }
  if (p.protocol !== 'http:' && p.protocol !== 'https:') {
    throw new BlockedFetch('proxy', 'the fetch relay must be an http or https URL');
  }
  return p;
}

/** The one public address the tunnel is opened to. */
async function checkedAddress(
  host: string,
  resolve: Resolve,
  allowPrivate: boolean,
): Promise<string> {
  if (net.isIP(host)) return host; // a literal was checked by checkUrl
  const all = await resolve(host).catch(() => []);
  const first = all[0];
  if (!first || (!allowPrivate && all.some((a) => isBlockedAddress(a.address)))) {
    throw new BlockedFetch('address', `${host} resolves to a non-public address`);
  }
  // A relay is more often reachable over IPv4 only.
  return (all.find((a) => a.family === 4) ?? first).address;
}

function connect(relay: URL, authority: string, timeoutMs: number): Promise<net.Socket> {
  const headers: Record<string, string> = { host: authority };
  if (relay.username) {
    const pair = `${decodeURIComponent(relay.username)}:${decodeURIComponent(relay.password)}`;
    headers['proxy-authorization'] = `Basic ${Buffer.from(pair).toString('base64')}`;
  }
  const secure = relay.protocol === 'https:';
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request({
      host: relay.hostname.replace(/^\[|\]$/g, ''),
      port: Number(relay.port || (secure ? 443 : 80)),
      method: 'CONNECT',
      path: authority,
      headers,
      agent: false,
    });
    const timer = setTimeout(
      () => req.destroy(new BlockedFetch('timeout', 'the fetch relay did not answer')),
      timeoutMs,
    );
    req.once('connect', (res, socket) => {
      clearTimeout(timer);
      if (res.statusCode === 200) return resolve(socket);
      socket.destroy();
      reject(new BlockedFetch('proxy', `the fetch relay answered HTTP ${res.statusCode}`));
    });
    req.once('error', (err) => {
      clearTimeout(timer);
      reject(
        err instanceof BlockedFetch
          ? err
          : new BlockedFetch('proxy', 'the fetch relay could not be reached'),
      );
    });
    req.end();
  });
}

export interface TunnelOptions {
  proxy: string;
  resolve: Resolve;
  allowPrivateHosts: string[];
  timeoutMs: number;
}

/** A socket to `u`'s host through the relay: TLS already up for an https URL. */
export async function tunnelTo(u: URL, o: TunnelOptions): Promise<net.Socket> {
  const relay = relayOf(o.proxy);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const address = await checkedAddress(host, o.resolve, o.allowPrivateHosts.includes(host));
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const authority = net.isIPv6(address) ? `[${address}]:${port}` : `${address}:${port}`;
  const socket = await connect(relay, authority, o.timeoutMs);
  if (u.protocol !== 'https:') return socket;
  return tls.connect({
    socket,
    servername: net.isIP(host) ? undefined : host,
    ALPNProtocols: ['http/1.1'],
  });
}
