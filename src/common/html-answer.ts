/**
 * A page for a person, attached to an exception whose JSON body is for a
 * program. The exception still travels to the one exception filter
 * (all-exceptions.filter.ts), so the refusal is recorded as any other; the
 * filter sends the page in place of the body, with the exception's status.
 */
const pages = new WeakMap<object, string>();

export function withHtmlAnswer<T extends object>(exception: T, html: string): T {
  pages.set(exception, html);
  return exception;
}

export function htmlAnswerOf(exception: unknown): string | undefined {
  return typeof exception === 'object' && exception !== null ? pages.get(exception) : undefined;
}
