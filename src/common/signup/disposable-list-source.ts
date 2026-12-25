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

/** The body as text, or null once it is longer than the cap. */
async function boundedText(response: Response): Promise<string | null> {
  if (Number(response.headers.get('content-length') ?? 0) > SOURCE_MAX_BYTES) return null;
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > SOURCE_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function answerOf(response: Response): Promise<SourceAnswer> {
  if (response.status === 304) return { kind: 'not-modified' };
  if (!response.ok) return { kind: 'error', code: `http_${response.status}` };
  const text = await boundedText(response);
  if (text === null) return { kind: 'error', code: 'too_large' };
  const domains = parseDomainList(text);
  if (!domains) return { kind: 'error', code: 'not_a_list' };
  if (domains.length === 0) return { kind: 'error', code: 'empty' };
  return { kind: 'list', domains, etag: response.headers.get('etag') };
}

export async function fetchDomainList(
  url: string,
  opts: { etag?: string | null; fetchImpl: typeof fetch; timeoutMs?: number },
): Promise<SourceAnswer> {
  if (!httpsUrl(url)) return { kind: 'error', code: 'not_https' };
  const headers: Record<string, string> = {
    accept: 'text/plain',
    'user-agent': 'disposable-list-refresh',
  };
  if (opts.etag) headers['if-none-match'] = opts.etag;
  try {
    const response = await opts.fetchImpl(url, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(opts.timeoutMs ?? SOURCE_TIMEOUT_MS),
    });
    return await answerOf(response);
  } catch (error: unknown) {
    // A DOMException from AbortSignal.timeout is not always an `Error` of this realm.
    const name = String((error as { name?: unknown } | null)?.name ?? '');
    return {
      kind: 'error',
      code: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable',
    };
  }
}
