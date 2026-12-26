import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, throwError } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { withHtmlAnswer } from '../common/html-answer';
import { authorizeErrorPage, pageLocale, wantsHtml } from './authorize-error-page';
import { authorizeErrorMapper, toOAuthException } from './oauth-errors';

interface BrowserRequest {
  headers?: Record<string, unknown>;
  query?: Record<string, unknown>;
}

/**
 * GET /oauth/authorize: the same codes and statuses, and for a browser
 * navigation (`Accept: text/html` first) a page a person can read goes with
 * the exception (authorize-error-page.ts, common/html-answer.ts). A program
 * that asks for JSON, or for nothing in particular, gets the JSON as before.
 */
@Injectable()
export class AuthorizeErrorInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((e: unknown) => {
        if (!(e instanceof HttpException)) return throwError(() => e);
        const shaped = toOAuthException(e, authorizeErrorMapper);
        const req = context.switchToHttp().getRequest<BrowserRequest>();
        if (!wantsHtml(req.headers?.accept)) return throwError(() => shaped);
        const body = shaped.getResponse() as { error?: unknown; error_description?: unknown } | string;
        const said = typeof body === 'object' && body !== null ? body : {};
        const locale = pageLocale({
          uiLocales: req.query?.ui_locales,
          cookie: req.headers?.cookie,
          acceptLanguage: req.headers?.['accept-language'],
        });
        const page = authorizeErrorPage(
          locale,
          typeof said.error === 'string' ? said.error : 'invalid_request',
          typeof said.error_description === 'string' ? said.error_description : '',
        );
        return throwError(() => withHtmlAnswer(shaped, page));
      }),
    );
  }
}

/** GET /oauth/authorize — RFC 6749 §4.1.2.1 codes, answered directly. */
export const authorizeErrors = new AuthorizeErrorInterceptor();
