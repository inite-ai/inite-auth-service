import { deploymentSetting } from '../deployment-config';
import { HttpException } from '@nestjs/common';
import {
  LEGACY_ERROR_CODES,
  PROBLEM_CODES,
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

/** Where the codes are documented: this deployment's own docs, one entry per code. */
export function problemTypeBase(): string {
  const docs = (deploymentSetting('FRONTEND_URL') || 'http://localhost:3000').replace(/\/+$/, '');
  return `${docs}/docs/problems#`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `urn:uuid:<request id>`, when the request id is a UUID (one this server made always is). */
export function problemInstance(requestId: string | undefined): string | undefined {
  return requestId && UUID.test(requestId) ? `urn:uuid:${requestId.toLowerCase()}` : undefined;
}

interface Described {
  status: number;
  body: Body;
  summary: string;
  fields?: string[];
}

function detailOf({ status, body, summary, fields }: Described): string {
  // A 5xx says nothing of its own: what failed is in the log, under the
  // request id in `instance`.
  if (status >= 500) return `${summary}. Nothing on your side needs to change; try again later.`;
  if (fields) return `Validation failed for: ${fields.join(', ') || 'the request'}`;
  if (typeof body.message === 'string' && body.message) return body.message;
  if (typeof body.error_description === 'string') return body.error_description;
  return summary;
}

function ownCode(body: Body): string | undefined {
  return typeof body.code === 'string' && /^[a-z][a-z0-9_]*$/.test(body.code) ? body.code : undefined;
}

/** The members the API had before problem documents; PROBLEM_LEGACY_MEMBERS keeps or drops them. */
export const LEGACY_MEMBERS = ['statusCode', 'message', 'error'] as const;

function withoutLegacyMembers(body: Body): Body {
  const rest = { ...body };
  for (const member of LEGACY_MEMBERS) delete rest[member];
  return rest;
}

/**
 * An error as an RFC 9457 problem document, in the shape the family's
 * services share.
 *
 * The members the body always had (`statusCode`, `message`, `error`, and any
 * other a handler put there) are kept as they were: a page or an SDK that
 * reads `message` keeps working, and `error` is never given another meaning.
 * Beside them: `type` (this deployment's problems page, at the entry for the
 * code), `title` (the same for every answer with this code), `status`,
 * `detail`, `instance` (`urn:uuid:<request id>`, the id of the
 * `X-Request-Id` header and of the log line) and `code`, snake_case, from
 * the catalogue (problem-codes.ts). A validation failure also lists the
 * names of the fields at fault, and nothing of their values, in `errors`.
 */
export function problemDocument(
  exception: unknown,
  requestId?: string,
  legacyMembers = true,
): { status: number; body: Body } {
  const { status, body } = plainErrorBody(exception);
  const fields = validationFields(exception);
  // A route family that always answered with a `code` of its own (the
  // organisation routes: `org_not_found`, `slug_taken`) keeps that word, and
  // is documented under the code of its status.
  const own = refusalMark(exception) ? undefined : ownCode(body);
  const known = problemCodeOf(exception);
  const code = own ?? known;
  const summary = isProblemCode(known) ? PROBLEM_CODES[known].summary : `HTTP ${status}`;
  const instance = problemInstance(requestId);
  return {
    status,
    body: {
      ...(legacyMembers ? body : withoutLegacyMembers(body)),
      type: `${problemTypeBase()}${known}`,
      title: summary,
      status,
      detail: detailOf({ status, body, summary, fields }),
      ...(instance ? { instance } : {}),
      code,
      ...(fields ? { errors: fields.map((field) => ({ field })) } : {}),
    },
  };
}
