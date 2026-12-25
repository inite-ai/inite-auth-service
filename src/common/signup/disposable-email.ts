import { settingDef } from '../settings/settings.registry';
import { DISPOSABLE_EMAIL_DOMAINS } from './disposable-email-domains';
import vendored from './data/disposable-email-blocklist.json';

/**
 * The bundled list, built once when the module loads: the vendored snapshot
 * of the disposable-email-domains project (data/disposable-email-blocklist.json,
 * CC0 1.0; `npm run signup:refresh-disposable-list` updates it as a reviewed
 * diff) and the entries kept here (disposable-email-domains.ts).
 */
const BUNDLED: ReadonlySet<string> = new Set([...vendored.domains, ...DISPOSABLE_EMAIL_DOMAINS]);

/** Where the vendored snapshot came from, for a test and for an operator asking. */
export const DISPOSABLE_LIST_SNAPSHOT = {
  source: vendored.source,
  license: vendored.license,
  commit: vendored.commit,
  snapshot: vendored.snapshot,
  size: BUNDLED.size,
} as const;

/** A comma-separated setting as lower-case domains, without a leading `@` or `.`. */
export function domainList(csv: string | undefined): Set<string> {
  return new Set(
    (csv ?? '')
      .split(',')
      .map((d) => d.trim().toLowerCase().replace(/^[@.]+/, '').replace(/\.+$/, ''))
      .filter(Boolean),
  );
}

/** The domain of an address, lower-case; null when there is none to read. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at < 0) return null;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '');
  return domain || null;
}

/**
 * The domain and each parent of it: `a.b.example.com` → itself,
 * `b.example.com`, `example.com`. The bare TLD is left out, so a list entry
 * can never be one by accident of matching.
 */
function suffixes(domain: string): string[] {
  const labels = domain.split('.');
  const out: string[] = [];
  for (let i = 0; i < labels.length - 1; i++) out.push(labels.slice(i).join('.'));
  return out.length > 0 ? out : [domain];
}

/** Whether the domain or a parent of it is in the list (`mx.example.com` is in a list naming `example.com`). */
export function domainOrParentIn(domain: string, list: ReadonlySet<string>): boolean {
  return suffixes(domain.toLowerCase()).some((d) => list.has(d));
}

export interface DisposableEmailLists {
  /** Operator additions to the bundled list. */
  blocked?: Set<string>;
  /** Operator exceptions: win over the bundled list and over `blocked`. */
  allowed?: Set<string>;
  /** False leaves the bundled list out: only `blocked` is matched. */
  bundled?: boolean;
}

/**
 * Whether the address is on a disposable-mail domain. Subdomains match: these
 * providers hand out `anything.provider.tld` freely, so an exact comparison
 * is passed by adding a label. An allowed entry is matched the same way and
 * wins, so an operator can exempt one domain without a release.
 */
export function isDisposableEmail(email: string, lists: DisposableEmailLists = {}): boolean {
  const domain = emailDomain(email);
  if (!domain) return false;
  const candidates = suffixes(domain);
  if (lists.allowed && candidates.some((d) => lists.allowed!.has(d))) return false;
  const bundled = lists.bundled !== false;
  return candidates.some((d) => (bundled && BUNDLED.has(d)) || lists.blocked?.has(d) === true);
}

/** The operator's lists and the switch of the bundled one, as the settings hold them. */
interface DomainSettings {
  value(key: string, fallback?: string): string;
  flag(key: string): boolean;
}

/**
 * The disposable-mail rule with the operator's settings applied: the bundled
 * list unless SIGNUP_DISPOSABLE_LIST_ENABLED is off, the additions of
 * SIGNUP_BLOCKED_EMAIL_DOMAINS, and the exceptions of
 * SIGNUP_ALLOWED_EMAIL_DOMAINS (its registry default when nobody set it). The one
 * reading of it: creating an account, attaching an address to one that
 * exists, and counting an address as a proven contact all ask here.
 */
export function isRefusedEmailDomain(settings: DomainSettings, email: string): boolean {
  return isDisposableEmail(email, {
    bundled: settings.flag('SIGNUP_DISPOSABLE_LIST_ENABLED'),
    blocked: domainList(settings.value('SIGNUP_BLOCKED_EMAIL_DOMAINS')),
    allowed: domainList(
      settings.value(
        'SIGNUP_ALLOWED_EMAIL_DOMAINS',
        settingDef('SIGNUP_ALLOWED_EMAIL_DOMAINS')?.default,
      ),
    ),
  });
}
