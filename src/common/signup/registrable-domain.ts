/**
 * Second-level labels that registries of two-letter country domains sell
 * under (`example.co.uk`, `example.com.au`).
 */
const SECOND_LEVEL = new Set([
  'ac',
  'biz',
  'co',
  'com',
  'edu',
  'go',
  'gob',
  'gov',
  'info',
  'ltd',
  'me',
  'mil',
  'ne',
  'net',
  'nom',
  'or',
  'org',
  'plc',
  'sch',
]);

/**
 * The part of a host name somebody registered: `mx1.mail.example.com` →
 * `example.com`, `a.example.co.uk` → `example.co.uk`.
 *
 * An approximation, not the Public Suffix List: the last two labels, or the
 * last three under a two-letter country domain with a generic second level.
 * It is used to count sign-ups per mail domain and per mail host, where a
 * name grouped a little too widely or too narrowly moves a quota and no more;
 * nothing is authorised by it.
 */
export function registrableDomain(host: string): string {
  const labels = host
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '')
    .split('.')
    .filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const tld = labels[labels.length - 1] ?? '';
  const second = labels[labels.length - 2] ?? '';
  const take = tld.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-take).join('.');
}
