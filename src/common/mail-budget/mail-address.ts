import * as crypto from 'crypto';

/** Mailboxes where dots in the local part do not matter (one mailbox, many spellings). */
const DOT_INSENSITIVE = new Set(['gmail.com']);
const DOMAIN_ALIASES: Record<string, string> = { 'googlemail.com': 'gmail.com' };

/** The recipient's domain, lower-cased, with a provider's second name folded into its first. */
export function recipientDomain(address: string): string {
  const at = address.lastIndexOf('@');
  const domain = (at === -1 ? '' : address.slice(at + 1)).trim().toLowerCase();
  return DOMAIN_ALIASES[domain] ?? domain;
}

/**
 * The form of an address that is COUNTED, never the one that is stored or
 * mailed. Lower case, no surrounding space, no `+tag`; for Gmail also no
 * dots. Several spellings of one mailbox then share one counter, so a
 * limit per recipient cannot be passed by respelling the address. Two
 * different mailboxes on a domain that gives `+` no meaning may share a
 * counter as a result; they are still delivered to as typed.
 */
export function canonicalAddress(address: string): string {
  const trimmed = address.trim().toLowerCase();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0) return trimmed;
  const domain = recipientDomain(trimmed);
  let local = trimmed.slice(0, at);
  const plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (DOT_INSENSITIVE.has(domain)) local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

/** What a counter or a list is keyed on: the SHA-256 of the canonical form, never the address. */
export function addressHash(address: string): string {
  return crypto.createHash('sha256').update(`mail-recipient:v1:${canonicalAddress(address)}`).digest('hex');
}
