import { settingDef } from '../settings/settings.registry';
import { DISPOSABLE_EMAIL_DOMAINS } from './disposable-email-domains';

/** The entries kept in this repository (disposable-email-domains.ts): the floor before any list is fetched. */
const KEPT_HERE: ReadonlySet<string> = new Set(DISPOSABLE_EMAIL_DOMAINS);

/**
 * The list the service fetched (DisposableListService), as it is in memory
 * now. Empty until a first fetch succeeds: until then only the entries kept
 * here and the operator's own additions refuse an address. It is module
 * state, not an injected service, because the rule is asked by plain
 * functions from places that hold no service (personal-workspace.service.ts).
 */
let fetched: ReadonlySet<string> = new Set();

/** Replace the fetched list. Called by DisposableListService alone, with a whole list. */
export function setFetchedDisposableDomains(domains: ReadonlySet<string>): void {
  fetched = domains;
}

/** How many fetched domains are in memory. */
export function fetchedDisposableDomainCount(): number {
  return fetched.size;
}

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
  return candidates.some(
    (d) => (bundled && (fetched.has(d) || KEPT_HERE.has(d))) || lists.blocked?.has(d) === true,
  );
}

/** The operator's lists and the switch of the bundled one, as the settings hold them. */
interface DomainSettings {
  value(key: string, fallback?: string): string;
  flag(key: string): boolean;
}

/**
 * The disposable-mail rule with the operator's settings applied: the fetched
 * list and the entries kept here unless SIGNUP_DISPOSABLE_LIST_ENABLED is
 * off, the additions of SIGNUP_BLOCKED_EMAIL_DOMAINS, and the exceptions of
 * SIGNUP_ALLOWED_EMAIL_DOMAINS (each one's registry default when nobody set it). The one
 * reading of it: creating an account, attaching an address to one that
 * exists, and counting an address as a proven contact all ask here.
 */
export function isRefusedEmailDomain(settings: DomainSettings, email: string): boolean {
  return isDisposableEmail(email, {
    bundled: settings.flag('SIGNUP_DISPOSABLE_LIST_ENABLED'),
    blocked: domainList(
      settings.value(
        'SIGNUP_BLOCKED_EMAIL_DOMAINS',
        settingDef('SIGNUP_BLOCKED_EMAIL_DOMAINS')?.default,
      ),
    ),
    allowed: domainList(
      settings.value(
        'SIGNUP_ALLOWED_EMAIL_DOMAINS',
        settingDef('SIGNUP_ALLOWED_EMAIL_DOMAINS')?.default,
      ),
    ),
  });
}
