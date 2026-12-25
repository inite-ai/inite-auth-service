import { BlockedFetch, safeFetch, type SafeResponse } from '../safe-fetch';

/**
 * One fetch of one source of disposable e-mail domains, and the reading of
 * what came back. No state: DisposableListService decides what to do with it.
 *
 * The request carries nothing but the URL, a generic User-Agent and, when
 * the source gave one before, its ETag. Only https is asked, no redirect is
 * followed, the answer is bounded in size and time, and it is a list only
 * if every line of it is a domain.
 */
export type SourceAnswer =
  | { kind: 'list'; domains: string[]; etag: string | null }
  | { kind: 'not-modified' }
  /** `code` is a stable code, never the body or a message from the far end. */
  | { kind: 'error'; code: string };

export const SOURCE_TIMEOUT_MS = 20_000;
export const SOURCE_MAX_BYTES = 8 * 1024 * 1024;
const MAX_SOURCES = 10;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

/** The setting as URLs: separated by commas or new lines; anything that is not an https URL is `refused`. */
export function parseSources(value: string): { urls: string[]; refused: string[] } {
  const urls: string[] = [];
  const refused: string[] = [];
  for (const raw of value.split(/[\s,]+/).filter(Boolean)) {
    const url = httpsUrl(raw);
    if (url && !urls.includes(url)) urls.push(url);
    else if (!url) refused.push(raw.slice(0, 200));
  }
  return { urls: urls.slice(0, MAX_SOURCES), refused };
}

function httpsUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    // No user:password@ in the URL: the list is fetched without credentials.
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * The text as a list of domains: one per line, blank lines and `#` comments
 * allowed. Null when any other line is not a domain: a page of HTML, an
 * error message or a truncated file is not taken as a shorter list.
 */
export function parseDomainList(text: string): string[] | null {
  const domains = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim().toLowerCase();
    if (!line || line.startsWith('#')) continue;
    if (!DOMAIN.test(line)) return null;
    domains.add(line);
  }
  return [...domains].sort();
}

/** How a source is fetched: `safeFetch`, or in tests the same with a loopback stub let through. */
export type SourceFetch = typeof safeFetch;

function answerOf(response: SafeResponse): SourceAnswer {
  if (response.status === 304) return { kind: 'not-modified' };
  if (response.status < 200 || response.status > 299) {
    return { kind: 'error', code: `http_${response.status}` };
  }
  const domains = parseDomainList(response.text());
  if (!domains) return { kind: 'error', code: 'not_a_list' };
  if (domains.length === 0) return { kind: 'error', code: 'empty' };
  const etag = response.headers.etag;
  return { kind: 'list', domains, etag: typeof etag === 'string' ? etag : null };
}

/** Why a fetch did not happen or did not finish, as a stable code. */
function codeOf(error: unknown): string {
  if (!(error instanceof BlockedFetch)) return 'unreachable';
  if (error.reason === 'size') return 'too_large';
  if (error.reason === 'timeout') return 'timeout';
  // address, port, protocol, redirects: the URL is one this server does not fetch.
  return `refused_${error.reason}`;
}

/**
 * Ask one source. Through `safeFetch` (common/safe-fetch.ts): https only,
 * a public address only (checked on the connection itself), no redirect
 * followed, the body and the time bounded.
 */
export async function fetchDomainList(
  url: string,
  opts: { etag?: string | null; fetchImpl?: SourceFetch; timeoutMs?: number } = {},
): Promise<SourceAnswer> {
  if (!httpsUrl(url)) return { kind: 'error', code: 'not_https' };
  const headers: Record<string, string> = {
    accept: 'text/plain',
    'user-agent': 'disposable-list-refresh',
  };
  if (opts.etag) headers['if-none-match'] = opts.etag;
  try {
    const response = await (opts.fetchImpl ?? safeFetch)(url, {
      headers,
      requireHttps: true,
      maxRedirects: 0,
      maxBytes: SOURCE_MAX_BYTES,
      timeoutMs: opts.timeoutMs ?? SOURCE_TIMEOUT_MS,
    });
    return answerOf(response);
  } catch (error: unknown) {
    return { kind: 'error', code: codeOf(error) };
  }
}
