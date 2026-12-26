import { BadRequestException, UnauthorizedException, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { lastValueFrom, throwError } from 'rxjs';
import { htmlAnswerOf } from '../../common/html-answer';
import { AllExceptionsFilter } from '../../common/all-exceptions.filter';
import { authorizeErrorPage, escapeHtml, pageLocale, wantsHtml } from '../authorize-error-page';
import { AuthorizeErrorInterceptor } from '../authorize-error.interceptor';

const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

function refuse(exception: unknown, headers: Record<string, string>, query: Record<string, string> = {}): Promise<unknown> {
  const context = { switchToHttp: () => ({ getRequest: () => ({ headers, query }) }) } as unknown as ExecutionContext;
  const next: CallHandler = { handle: () => throwError(() => exception) };
  return lastValueFrom(new AuthorizeErrorInterceptor().intercept(context, next)).catch((e: unknown) => e);
}

describe('GET /oauth/authorize refusals that cannot redirect', () => {
  it('a program gets the OAuth JSON body, with or without an Accept header', async () => {
    for (const accept of ['application/json', '*/*', 'application/json, text/html', undefined]) {
      const e = await refuse(new BadRequestException('Invalid redirect_uri'), accept ? { accept } : {});
      expect(htmlAnswerOf(e)).toBeUndefined();
      expect((e as BadRequestException).getResponse()).toEqual({ error: 'invalid_request', error_description: 'Invalid redirect_uri' });
    }
  });

  it('a browser navigation gets a page with the same status and the same code', async () => {
    const e = await refuse(new UnauthorizedException('Invalid client'), { accept: BROWSER });
    expect((e as UnauthorizedException).getStatus()).toBe(401);
    expect((e as UnauthorizedException).getResponse()).toMatchObject({ error: 'invalid_client' });
    const page = htmlAnswerOf(e) ?? '';
    expect(page).toContain('<html lang="en">');
    expect(page).toContain('invalid_client: Invalid client');
    expect(page).not.toMatch(/<script|<a |href=/);
  });

  it('the page is in the language asked for: ui_locales, then the cookie, then the browser', async () => {
    const byParam = await refuse(new BadRequestException('Invalid redirect_uri'), { accept: BROWSER, cookie: 'inite.locale=es', 'accept-language': 'pt-BR' }, { ui_locales: 'fr ru' });
    expect(htmlAnswerOf(byParam)).toContain('<html lang="ru">');
    expect(pageLocale({ cookie: 'a=b; inite.locale=es', acceptLanguage: 'pt-BR,pt;q=0.9' })).toBe('es');
    expect(pageLocale({ acceptLanguage: 'pt-BR,pt;q=0.9,en;q=0.8' })).toBe('pt');
    expect(pageLocale({ uiLocales: 'xx', cookie: 'inite.locale=zz', acceptLanguage: 'de' })).toBe('en');
  });

  it('nothing the request carried is written unescaped', () => {
    const page = authorizeErrorPage('en', '"><script>alert(1)</script>', '<img src=x onerror=alert(1)>');
    expect(page).not.toContain('<script>');
    expect(page).not.toContain('<img');
    expect(escapeHtml(`<&>"'`)).toBe('&#60;&#38;&#62;&#34;&#39;');
  });

  it('every language has every sentence', () => {
    for (const locale of ['en', 'ru', 'es', 'pt'] as const) {
      for (const code of ['invalid_client', 'invalid_request', 'invalid_target', 'invalid_scope', 'something_else']) {
        const page = authorizeErrorPage(locale, code, 'd');
        expect(page).not.toContain('undefined');
        expect(page).toContain(`<html lang="${locale}">`);
      }
    }
  });

  it('asks for HTML only when HTML comes before JSON', () => {
    expect(wantsHtml(BROWSER)).toBe(true);
    expect(wantsHtml('application/json, text/html')).toBe(false);
    expect(wantsHtml('*/*')).toBe(false);
    expect(wantsHtml(undefined)).toBe(false);
  });

  it('the exception filter sends the page with the status, after recording the refusal like any other', async () => {
    const e = await refuse(new UnauthorizedException('Invalid client'), { accept: BROWSER });
    const sent: { status?: number; type?: string; body?: string; cache?: string } = {};
    const res = {
      headersSent: false,
      status(code: number) { sent.status = code; return res; },
      type(t: string) { sent.type = t; return res; },
      setHeader(name: string, value: string) { if (name === 'Cache-Control') sent.cache = value; return res; },
      send(body: string) { sent.body = body; return res; },
    };
    const req = { method: 'GET', url: '/v1/oauth/authorize', originalUrl: '/v1/oauth/authorize', headers: {} };
    const host = { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) };
    new AllExceptionsFilter(undefined).catch(e, host as never);
    expect(sent).toMatchObject({ status: 401, type: 'html', cache: 'no-store' });
    expect(sent.body).toContain('invalid_client');
  });
});
