import { Injectable } from '@nestjs/common';
import { Resolver } from 'node:dns/promises';
import { registrableDomain } from './registrable-domain';

/**
 * Where mail for a domain goes: the host of its lowest-preference MX record;
 * the domain itself when it has an address and no MX (RFC 5321 §5.1);
 * nowhere; or not known, when the resolver did not answer in time.
 */
export type MailRoute =
  | { kind: 'mx'; host: string }
  | { kind: 'address' }
  | { kind: 'none' }
  | { kind: 'unknown' };

/** The three questions asked of DNS. Replaced in tests. */
export interface MailDns {
  mx(domain: string): Promise<Array<{ exchange: string; priority: number }>>;
  a(domain: string): Promise<string[]>;
  aaaa(domain: string): Promise<string[]>;
}

const QUERY_TIMEOUT_MS = 1500;
const OVERALL_TIMEOUT_MS = 3000;
const KNOWN_TTL_MS = 10 * 60 * 1000;
const UNKNOWN_TTL_MS = 30 * 1000;
const CACHE_MAX = 5000;
/** The answers that say the name, or the record, does not exist. Anything else is "not known". */
const ABSENT = new Set(['ENOTFOUND', 'ENODATA']);

function systemDns(): MailDns {
  const resolver = new Resolver({ timeout: QUERY_TIMEOUT_MS, tries: 1 });
  return {
    mx: (domain) => resolver.resolveMx(domain),
    a: (domain) => resolver.resolve4(domain),
    aaaa: (domain) => resolver.resolve6(domain),
  };
}

const codeOf = (error: unknown): string => String((error as { code?: unknown })?.code ?? '');

/**
 * Looks up where a domain's mail goes, with a short timeout and a small
 * cache. A lookup that fails for any reason other than "no such name" or
 * "no such record" is `unknown`, and callers let `unknown` through: a slow
 * resolver must not stop people signing up.
 */
@Injectable()
export class MailDomainResolver {
  /** The resolver's questions; a test puts its own answers here. */
  dns: MailDns = systemDns();
  private readonly cache = new Map<string, { until: number; route: MailRoute }>();

  async route(domain: string, now: number = Date.now()): Promise<MailRoute> {
    const name = domain.trim().toLowerCase().replace(/\.+$/, '');
    const held = this.cache.get(name);
    if (held && held.until > now) return held.route;
    const route = await this.lookup(name);
    if (this.cache.size >= CACHE_MAX) this.cache.clear();
    const ttl = route.kind === 'unknown' ? UNKNOWN_TTL_MS : KNOWN_TTL_MS;
    this.cache.set(name, { until: now + ttl, route });
    return route;
  }

  /** The name a mail host is counted under: the registrable part of the MX host. */
  static hostKey(route: MailRoute): string | null {
    return route.kind === 'mx' ? registrableDomain(route.host) : null;
  }

  private async lookup(name: string): Promise<MailRoute> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<MailRoute>((done) => {
      timer = setTimeout(() => done({ kind: 'unknown' }), OVERALL_TIMEOUT_MS);
    });
    try {
      return await Promise.race([this.ask(name), late]);
    } catch {
      return { kind: 'unknown' };
    } finally {
      clearTimeout(timer);
    }
  }

  private async ask(name: string): Promise<MailRoute> {
    try {
      const host = primaryExchange(await this.dns.mx(name));
      // RFC 7505: a single MX of "." says the domain takes no mail.
      return host ? { kind: 'mx', host } : { kind: 'none' };
    } catch (error: unknown) {
      const code = codeOf(error);
      if (code === 'ENOTFOUND') return { kind: 'none' };
      if (code !== 'ENODATA') return { kind: 'unknown' };
    }
    const [a, aaaa] = await Promise.all([this.has(this.dns.a(name)), this.has(this.dns.aaaa(name))]);
    if (a === true || aaaa === true) return { kind: 'address' };
    return a === false && aaaa === false ? { kind: 'none' } : { kind: 'unknown' };
  }

  /** True: there is a record; false: there is none; null: the resolver did not say. */
  private async has(answer: Promise<string[]>): Promise<boolean | null> {
    try {
      return (await answer).length > 0;
    } catch (error: unknown) {
      return ABSENT.has(codeOf(error)) ? false : null;
    }
  }
}

/** The exchange of the lowest preference, lower-case; the first by name among equals. */
function primaryExchange(records: Array<{ exchange: string; priority: number }>): string | null {
  const hosts = records
    .map((r) => ({ host: r.exchange.trim().toLowerCase().replace(/\.+$/, ''), priority: r.priority }))
    .filter((r) => r.host.length > 0)
    .sort((x, y) => x.priority - y.priority || x.host.localeCompare(y.host));
  return hosts[0]?.host ?? null;
}
