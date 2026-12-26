import type { Request, Response } from 'express';
import { localeFromAcceptLanguage, localeOfRequest, asLocale, SUPPORTED_LOCALES } from '../locale';
import { requestContext } from '../request-context';
import { RequestContextMiddleware } from '../request-context.middleware';

/**
 * The language a request is made in. It decides the language of a mail to an
 * address with no account and the language a new account starts with, so it
 * is one of ours or nothing: a header is never stored or printed as it came.
 */
describe('the language of a request', () => {
  it('is the first of ours in Accept-Language, by weight and then by order', () => {
    expect(localeFromAcceptLanguage('ru')).toBe('ru');
    expect(localeFromAcceptLanguage('pt-BR,pt;q=0.9,en;q=0.8')).toBe('pt');
    expect(localeFromAcceptLanguage('de-DE, es-419;q=0.7, en;q=0.9')).toBe('en');
    expect(localeFromAcceptLanguage('fr;q=1.0, es;q=0.5')).toBe('es');
    expect(localeFromAcceptLanguage('ES_mx')).toBe('es');
  });

  it('is none when the header names none of ours, refuses ours, or is not a header', () => {
    expect(localeFromAcceptLanguage('de, fr;q=0.8')).toBeNull();
    expect(localeFromAcceptLanguage('ru;q=0')).toBeNull();
    expect(localeFromAcceptLanguage('*')).toBeNull();
    expect(localeFromAcceptLanguage('')).toBeNull();
    expect(localeFromAcceptLanguage(undefined)).toBeNull();
    expect(localeFromAcceptLanguage(['ru'])).toBeNull();
    expect(localeFromAcceptLanguage(`ru,${'x'.repeat(500)}`)).toBeNull();
  });

  it("is the sign-in pages' cookie before the browser's header", () => {
    expect(localeOfRequest({ cookie: 'a=b; inite.locale=es; c=d', 'accept-language': 'ru' })).toBe('es');
    expect(localeOfRequest({ cookie: 'inite.locale=klingon', 'accept-language': 'ru' })).toBe('ru');
    expect(localeOfRequest({ cookie: 'xinite.locale=es' })).toBeNull();
    expect(localeOfRequest({})).toBeNull();
  });

  it('takes only a value of the list as a language', () => {
    for (const locale of SUPPORTED_LOCALES) expect(asLocale(locale)).toBe(locale);
    for (const other of ['EN', 'en-US', 'de', '', null, undefined, 1, {}]) expect(asLocale(other)).toBeNull();
  });

  it('is in the request context for whatever the request does next', () => {
    const seen: Array<string | null> = [];
    const use = (headers: Record<string, string>): void =>
      new RequestContextMiddleware().use(
        { headers } as unknown as Request,
        { setHeader: () => undefined } as unknown as Response,
        () => seen.push(requestContext.getLocale()),
      );
    use({ 'accept-language': 'pt-BR,en;q=0.5' });
    use({ 'accept-language': 'de' });
    use({});
    expect(seen).toEqual(['pt', null, null]);
    expect(requestContext.getLocale()).toBeNull();
  });
});
