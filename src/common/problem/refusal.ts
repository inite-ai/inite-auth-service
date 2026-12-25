import type { HttpException } from '@nestjs/common';
import type { ProblemCode } from './problem-codes';
import type { RefusalReason } from './refusal-reasons';

interface Marked {
  code: ProblemCode;
  reason: RefusalReason;
}

/** Kept beside the exception, never in it: nothing here can reach a response body. */
const marks = new WeakMap<object, Marked>();

/**
 * Say what a refusal is: the problem `code` the caller reads, and the
 * internal `reason` the security event records (the code, when no finer one
 * is given). The exception, its class, its status and its body are returned
 * unchanged, so what the caller is sent stays what it was.
 *
 *   throw refusal(new UnauthorizedException('Invalid credentials'), 'bad_credentials', 'unknown_account');
 */
export function refusal<T extends HttpException>(
  exception: T,
  code: ProblemCode,
  reason: RefusalReason = code,
): T {
  marks.set(exception, { code, reason });
  return exception;
}

export function refusalMark(exception: unknown): Marked | undefined {
  return typeof exception === 'object' && exception !== null ? marks.get(exception) : undefined;
}
