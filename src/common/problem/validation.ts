import { HttpException, ValidationError, ValidationPipe } from '@nestjs/common';
import { refusal } from './refusal';

const fieldsOf = new WeakMap<object, string[]>();

const MAX_FIELDS = 50;
const MAX_NAME = 100;

/** The property paths that failed (`email`, `oauthParams.clientId`), never a value. */
function fieldNames(errors: ValidationError[], prefix = ''): string[] {
  const names: string[] = [];
  for (const error of errors) {
    const path = `${prefix}${error.property}`.slice(0, MAX_NAME);
    if (error.constraints && Object.keys(error.constraints).length > 0) names.push(path);
    if (error.children?.length) names.push(...fieldNames(error.children, `${path}.`));
  }
  return [...new Set(names)].slice(0, MAX_FIELDS);
}

export function validationFields(exception: unknown): string[] | undefined {
  return typeof exception === 'object' && exception !== null
    ? fieldsOf.get(exception)
    : undefined;
}

/**
 * The global validation pipe. It refuses what Nest's own refuses, with the
 * same status and body; the exception is also marked `validation_failed` and
 * remembers which fields failed, for the problem document (problem.ts).
 */
export class ProblemValidationPipe extends ValidationPipe {
  public override createExceptionFactory() {
    const inner = super.createExceptionFactory();
    return (errors: ValidationError[] = []): unknown => {
      const exception: unknown = inner(errors);
      if (!(exception instanceof HttpException)) return exception;
      fieldsOf.set(exception, fieldNames(errors));
      return refusal(exception, 'validation_failed');
    };
  }
}
