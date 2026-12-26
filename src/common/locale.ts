/**
 * The languages this service speaks: the ones the sign-in pages have
 * (frontend/lib/i18n) and the ones a mail is written in (src/email/i18n).
 * `users.locale` holds one of them or null (migration 0054 has the same
 * list in a CHECK; a new language is added there first).
 */
export const SUPPORTED_LOCALES = ['en', 'ru', 'es', 'pt'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'en';

/** The cookie the sign-in pages keep the person's choice in (frontend/lib/i18n/index.tsx). */
export const LOCALE_COOKIE = 'inite.locale';

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/** A stored or received value as a language, or null: anything else is not trusted to be one. */
export function asLocale(value: unknown): Locale | null {
  return isLocale(value) ? value : null;
}

/** A BCP 47 tag by its primary subtag: `pt-BR` is `pt`, `es-419` is `es`. */
function ofTag(tag: string): Locale | null {
  return asLocale(tag.trim().toLowerCase().split(/[-_]/)[0]);
}

// A header longer than this is not a browser's; it is not read.
const HEADER_MAX = 400;

/**
 * The first supported language of an `Accept-Language` header (RFC 9110
 * §12.5.4), by descending `q`; a range with `q=0` is one the reader refuses.
 * Null when it names none of ours.
 */
export function localeFromAcceptLanguage(header: unknown): Locale | null {
  if (typeof header !== 'string' || !header || header.length > HEADER_MAX) return null;
  const ranges = header.split(',').map((part, index) => {
    const [tag = '', ...params] = part.split(';');
    const q = params.map((p) => /^\s*q=([0-9.]+)\s*$/i.exec(p)?.[1]).find((v) => v !== undefined);
    const weight = q === undefined ? 1 : Number(q);
    return { tag, weight: Number.isFinite(weight) ? weight : 0, index };
  });
  ranges.sort((a, b) => b.weight - a.weight || a.index - b.index);
  for (const range of ranges) {
    if (range.weight <= 0) continue;
    const locale = ofTag(range.tag);
    if (locale) return locale;
  }
  return null;
}

function localeFromCookie(header: unknown): Locale | null {
  if (typeof header !== 'string' || header.length > 8192) return null;
  for (const pair of header.split(';')) {
    const at = pair.indexOf('=');
    if (at > 0 && pair.slice(0, at).trim() === LOCALE_COOKIE) return asLocale(pair.slice(at + 1).trim());
  }
  return null;
}

/**
 * The language a request is made in: the choice the sign-in pages keep in
 * their cookie, else `Accept-Language` (the pages' API client sets it to the
 * language on screen; a plain navigation carries the browser's). Null when
 * neither names a language we have: the caller decides what that means.
 */
export function localeOfRequest(headers: { cookie?: unknown; 'accept-language'?: unknown }): Locale | null {
  return localeFromCookie(headers.cookie) ?? localeFromAcceptLanguage(headers['accept-language']);
}
