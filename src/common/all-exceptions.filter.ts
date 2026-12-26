import { Catch, ArgumentsHost, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Request, Response } from 'express';
import { createLogger } from './logger.service';
import { requestContext } from './request-context';
import { reportHttpRefusal } from '../security-events/http-refusal';
import { PROBLEM_CONTENT_TYPE, errorShapeOf, problemDocument } from './problem/problem';
import { htmlAnswerOf } from './html-answer';

/**
 * The one exception filter: every error of every route leaves through here.
 *
 * An OAuth, OIDC or SCIM protocol endpoint (problem.ts, `errorShapeOf`) is
 * answered exactly as before, by Nest's BaseExceptionFilter: an
 * `{ error, error_description }` body thrown as an HttpException passes
 * byte for byte, as the client libraries that parse it expect.
 *
 * Every other route answers an error as an RFC 9457 problem document
 * (`application/problem+json`): the body it always had, with `type`,
 * `title`, `status`, `detail`, `instance` and a `code` from the closed
 * catalogue beside its members. An unexpected error is the generic 500 and says nothing of
 * what went wrong inside.
 *
 * 5xx and unhandled errors are logged with their stack; 403 and 429 are
 * recorded as security events.
 */
@Catch()
export class AllExceptionsFilter extends BaseExceptionFilter {
  private readonly logger = createLogger('ExceptionFilter');

  /**
   * @param legacyMembers whether a problem document also carries the old
   *   `statusCode`, `message` and `error` (runtime setting
   *   PROBLEM_LEGACY_MEMBERS); they are kept when nothing says otherwise.
   */
  constructor(
    adapter?: ConstructorParameters<typeof BaseExceptionFilter>[0],
    private readonly legacyMembers: () => boolean = () => true,
  ) {
    super(adapter);
  }

  override catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    this.record(exception, req);
    const res = http.getResponse<Response>();
    const page = htmlAnswerOf(exception);
    if (page !== undefined && exception instanceof HttpException && !res.headersSent) {
      // A browser navigation the route answers with a page (html-answer.ts): same status, recorded above.
      res.status(exception.getStatus()).type('html').setHeader('Cache-Control', 'no-store').send(page);
      return;
    }
    if (errorShapeOf(req.originalUrl ?? req.url) === 'protocol' || res.headersSent) {
      super.catch(exception, host);
      return;
    }
    const { status, body } = problemDocument(
      exception,
      requestContext.getRequestId(),
      this.legacyMembers(),
    );
    res.status(status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(body));
  }

  private record(exception: unknown, req: Request): void {
    // The path only: a query string can carry a credential.
    const where = `${req.method} ${(req.originalUrl ?? req.url ?? '').split('?')[0]}`;
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      // 4xx are client faults (bad grant, unauthorized, validation): routine,
      // not logged as errors. 5xx thrown deliberately still warrant a record.
      if (status >= 500) this.logger.error(`${where} -> ${status}`, exception.stack, { path: req.url });
      // A 403 is a policy refusal and a 429 a rate-limit hit: both are
      // security events (security-events/http-refusal.ts).
      reportHttpRefusal(req, exception);
      return;
    }
    // Truly unexpected: log the full stack so the 500 isn't silent.
    const message = exception instanceof Error ? exception.message : 'Unknown error';
    const stack = exception instanceof Error ? exception.stack : undefined;
    this.logger.error(`Unhandled error: ${where}: ${message}`, stack, { path: req.url });
  }
}
