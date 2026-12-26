import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { requestContext, traceIdOf } from './request-context';
import { localeOfRequest } from './locale';

/**
 * Stamp every request with a correlation ID stored in
 * AsyncLocalStorage, plus echo it back via `X-Request-Id` so the
 * caller can quote it in support tickets.
 *
 * If the inbound request already carries `X-Request-Id` (e.g. from
 * an upstream proxy or another service in the same trace), keep it
 * verbatim so logs span the chain. Length-cap at 128 chars to
 * prevent log injection.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = (req.headers['x-request-id'] as string | undefined) ?? '';
    const requestId =
      incoming && incoming.length > 0 && incoming.length <= 128
        ? incoming
        : randomUUID();

    res.setHeader('X-Request-Id', requestId);

    // req.ip is set by clientIpMiddleware (see common/client-ip.ts).
    const ip = req.ip || '';
    const userAgent =
      (req.headers['user-agent'] as string | undefined) ?? '';

    const traceId = traceIdOf(req.headers.traceparent);

    const locale = localeOfRequest(req.headers);

    requestContext.run(
      { requestId, ip, userAgent, ...(traceId ? { traceId } : {}), ...(locale ? { locale } : {}) },
      () => next(),
    );
  }
}
