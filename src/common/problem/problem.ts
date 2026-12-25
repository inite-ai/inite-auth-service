import { HttpException } from '@nestjs/common';
import { STATUS_CODES } from 'node:http';
import {
  LEGACY_ERROR_CODES,
  isProblemCode,
  problemCodeForStatus,
  type ProblemCode,
} from './problem-codes';
import { refusalMark } from './refusal';
import { validationFields } from './validation';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/**
 * Which error format a path answers in.
 *
 * `protocol`: everything under `/v1/oauth/` keeps the error bodies its RFCs
 * define (RFC 6749 §5.2, 7009, 7591, 7662, 8628, 9126), SCIM keeps RFC
 * 7644's, and the discovery documents are left alone; a client library
 * parses those, and nothing here touches them. The whole OAuth tree is kept
 * out, its consent and device-approval routes included: there a member named
 * `code` already means an authorization code, and a problem's `code` beside
 * it could be taken for one.
 * `problem`: everything else is this server's own API and answers an error
 * as an RFC 9457 problem document.
 */
export type ErrorShape = 'protocol' | 'problem';

const PROTOCOL_PREFIXES = ['/v1/oauth/', '/scim/', '/.well-known/'];

export function errorShapeOf(url: string | undefined): ErrorShape {
  const path = (url ?? '').split('?')[0] ?? '';
  return PROTOCOL_PREFIXES.some((prefix) => path.startsWith(prefix)) ? 'protocol' : 'problem';
}

type Body = Record<string, unknown>;

const isObject = (value: unknown): value is Body =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What an error answered before problem documents: the body of the exception, as Nest sends it. */
export function plainErrorBody(exception: unknown): { status: number; body: Body } {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    return { status, body: isObject(response) ? response : { statusCode: status, message: response } };
  }
  // An error raised by a middleware (body-parser) names its own status.
  const raised = exception as { statusCode?: unknown; message?: unknown } | null;
  if (raised && typeof raised.statusCode === 'number' && typeof raised.message === 'string') {
    return {
      status: raised.statusCode,
      body: { statusCode: raised.statusCode, message: raised.message },
    };
  }
  return { status: 500, body: { statusCode: 500, message: 'Internal server error' } };
}

/**
 * The problem code of an error: the one its throw site named (refusal.ts),
 * else the one a known `error` code of its body stands for, else the
 * status's.
 */
export function problemCodeOf(exception: unknown): ProblemCode | `http_${number}` {
  const marked = refusalMark(exception);
  if (marked) return marked.code;
  const { status, body } = plainErrorBody(exception);
  const legacy = typeof body.error === 'string' ? LEGACY_ERROR_CODES[body.error] : undefined;
  if (legacy) return legacy;
  if (isProblemCode(body.code)) return body.code;
  return problemCodeForStatus(status);
}

function detailOf(body: Body): string | undefined {
  if (typeof body.message === 'string' && body.message) return body.message;
  if (Array.isArray(body.message)) return 'The request has fields that are missing or not valid.';
  if (typeof body.error_description === 'string') return body.error_description;
  return undefined;
}

/**
 * An error as an RFC 9457 problem document.
 *
 * The members the body always had (`statusCode`, `message`, `error`, and any
 * other a handler put there) are kept as they were: a page or an SDK that
 * reads `message` keeps working. Beside them: `type` (`about:blank`: the
 * `code` says which problem it is), `title` (the status phrase), `status`,
 * `detail` and `code` from the catalogue (problem-codes.ts). A validation
 * failure also lists the names of the fields at fault, and nothing of their
 * values, in `errors`.
 */
export function problemDocument(exception: unknown): { status: number; body: Body } {
  const { status, body } = plainErrorBody(exception);
  const fields = validationFields(exception);
  const detail = detailOf(body);
  return {
    status,
    body: {
      ...body,
      type: 'about:blank',
      title: STATUS_CODES[status] ?? 'Error',
      status,
      ...(detail ? { detail } : {}),
      code: problemCodeOf(exception),
      ...(fields ? { errors: fields.map((field) => ({ field })) } : {}),
    },
  };
}
