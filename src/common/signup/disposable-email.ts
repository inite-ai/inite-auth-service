import { DISPOSABLE_EMAIL_DOMAINS } from './disposable-email-domains';

const BUNDLED = new Set(DISPOSABLE_EMAIL_DOMAINS);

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

export interface DisposableEmailLists {
  /** Operator additions to the bundled list. */
  blocked?: Set<string>;
  /** Operator exceptions: win over the bundled list and over `blocked`. */
  allowed?: Set<string>;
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
  return candidates.some((d) => BUNDLED.has(d) || lists.blocked?.has(d) === true);
}

/** The two operator lists, as the settings hold them. */
interface DomainSettings {
  value(key: string, fallback?: string): string;
}

/**
 * The disposable-mail rule with the operator's lists applied
 * (SIGNUP_BLOCKED_EMAIL_DOMAINS, SIGNUP_ALLOWED_EMAIL_DOMAINS). The one
 * reading of it: creating an account, attaching an address to one that
 * exists, and counting an address as a proven contact all ask here.
 */
export function isRefusedEmailDomain(settings: DomainSettings, email: string): boolean {
  return isDisposableEmail(email, {
    blocked: domainList(settings.value('SIGNUP_BLOCKED_EMAIL_DOMAINS')),
    allowed: domainList(settings.value('SIGNUP_ALLOWED_EMAIL_DOMAINS')),
  });
}
