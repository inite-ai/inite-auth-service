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

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&#x3D;': '=',
  '&nbsp;': ' ',
};

/** Blocks whose content is not text for a reader. */
const UNREAD_BLOCKS = ['style', 'head', 'title', 'script'];

/**
 * The markup of `html` taken out one character at a time: everything from a
 * `<` to the next `>` goes, and so does the content of the blocks nobody
 * reads. `tag` is called for each tag and returns what stands in its place.
 * No `<` or `>` of the input reaches the output.
 */
function withoutTags(html: string, tag: (name: string, raw: string) => string): string {
  let out = '';
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open < 0) return out + html.slice(at).split('>').join('');
    out += html.slice(at, open).split('>').join('');
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open);
      if (end < 0) return out;
      at = end + 3;
      continue;
    }
    const close = html.indexOf('>', open);
    if (close < 0) return out;
    const raw = html.slice(open + 1, close);
    const name = (/^\/?[a-z0-9]+/i.exec(raw)?.[0] ?? '').toLowerCase();
    at = close + 1;
    if (UNREAD_BLOCKS.includes(name)) {
      const end = html.toLowerCase().indexOf(`</${name}`, at);
      if (end < 0) return out;
      at = end;
      continue;
    }
    out += tag(name, raw);
  }
  return out;
}

const LINE_AFTER = new Set(['/p', '/div', '/h1', '/h2', '/h3', '/h4', '/h5', '/h6', '/li', '/tr', '/table', 'br']);

/**
 * The plain-text part of a mail, from its HTML. Links keep their target in
 * brackets, blocks become lines. Enough for the short transactional mails
 * of this service; not a general converter.
 */
export function htmlToText(html: string): string {
  // A link is marked while its tags are walked, and written once its label is known.
  const walked = withoutTags(html.replace(/[\uE000-\uE002]/g, ''), (name, raw) => {
    if (name === 'a') return `\uE000${/href="([^"]*)"/i.exec(raw)?.[1] ?? ''}\uE001`;
    if (name === '/a') return '\uE002';
    return LINE_AFTER.has(name) ? '\n' : '';
  });
  return walked
    .replace(/\uE000([^\uE001]*)\uE001([^\uE002]*)\uE002/g, (_m, target: string, label: string) => {
      const shown = label.trim();
      return shown === target || target.startsWith('mailto:') ? shown : `${shown} [ ${target} ]`;
    })
    .replace(/[\uE000-\uE002]/g, '')
    .replace(/&(amp|lt|gt|quot|#39|#x27|#x3D|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
