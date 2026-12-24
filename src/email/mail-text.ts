/**
 * What may be printed in a mail from a value this server did not write.
 *
 * A name, a client's name or an address is typed by somebody; the person who
 * gets the mail is not always that somebody. Nothing typed is ever markup in
 * a mail, and nothing typed that a mail client would turn into a link is
 * printed at all.
 */

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * For every value interpolated into mail HTML that is not a constant of the
 * caller: text content and double-quoted attribute values, the only two
 * places the mails of this service put one.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

// A scheme, a `www.` or a dot between two word characters: what mail clients link by themselves.
const LINK_LIKE = /:\/\/|www\.|[\p{L}\p{N}_-]\.[\p{L}\p{N}_-]/iu;
 
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export const PERSON_NAME_MAX = 80;

/** Whether a text would read as a link or carries markup or control characters. */
export function looksLikeLinkOrMarkup(value: string): boolean {
  return LINK_LIKE.test(value) || CONTROL.test(value) || /[<>]/.test(value);
}

/**
 * A person's name as a mail may print it, or null when it is not printed:
 * empty, too long, or reading as a link or markup. The caller greets
 * without a name then. Still to be escaped where it lands in HTML.
 */
export function displayName(name: string | null | undefined): string | null {
  const trimmed = (name ?? '').trim();
  if (!trimmed || trimmed.length > PERSON_NAME_MAX || looksLikeLinkOrMarkup(trimmed)) return null;
  return trimmed;
}

/** A value for a Subject line or a short label: one line, no markup, never link-like. */
export function plainLabel(value: string | null | undefined, fallback: string): string {
  return displayName(value) ?? fallback;
}
