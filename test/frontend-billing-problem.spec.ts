import { billingProblemOf, billingProblemOfError } from '../frontend/lib/billing-problem';

/**
 * How the account page reads an error from INITE Billing
 * (frontend/lib/billing-problem.ts). Billing answers RFC 9457 problem
 * documents and, for now, NestJS's `{ statusCode, message, error }` beside
 * them; it will drop the old members. The frontend has no test runner of its
 * own, and the helper has no imports, so it is held here.
 */
describe('a Billing error body is read as a problem document, the old shape as a fallback', () => {
  const PROBLEM = {
    type: 'https://billing.inite.ai/docs/problems#not_found',
    title: 'Not found',
    status: 404,
    detail: 'Price not found',
    instance: 'urn:uuid:00000000-0000-4000-8000-000000000000',
    code: 'not_found',
  };
  const OLD = { statusCode: 404, message: 'Price not found (old)', error: 'Not Found' };

  it('reads a problem document that has no old members', () => {
    expect(billingProblemOf(PROBLEM)).toEqual({
      status: 404,
      code: 'not_found',
      message: 'Price not found',
    });
  });

  it('reads the old shape alone', () => {
    expect(billingProblemOf(OLD)).toEqual({
      status: 404,
      code: undefined,
      message: 'Price not found (old)',
    });
  });

  it('prefers the problem members when both shapes are sent', () => {
    expect(billingProblemOf({ ...OLD, statusCode: 400, ...PROBLEM })).toEqual({
      status: 404,
      code: 'not_found',
      message: 'Price not found',
    });
  });

  it('joins an old list of messages', () => {
    expect(
      billingProblemOf({ statusCode: 400, message: ['amount must be positive', 'to is required'] })
        .message,
    ).toBe('amount must be positive; to is required');
  });

  it('falls back to the title when there is neither detail nor message', () => {
    expect(billingProblemOf({ title: 'Conflict', status: 409, code: 'conflict' }).message).toBe(
      'Conflict',
    );
    expect(billingProblemOf({ detail: '', message: [], title: 'Conflict' }).message).toBe(
      'Conflict',
    );
  });

  it('keeps an upper-case code as sent', () => {
    expect(billingProblemOf({ status: 402, code: 'INSUFFICIENT_CREDITS' }).code).toBe(
      'INSUFFICIENT_CREDITS',
    );
  });

  it.each([undefined, null, '', 'Bad Gateway', 42, []])('has nothing to say about %p', (data) => {
    expect(billingProblemOf(data)).toEqual({ status: undefined, code: undefined, message: null });
  });

  it('reads the body of an axios error, and nothing from an error without one', () => {
    expect(billingProblemOfError({ response: { data: PROBLEM } }).message).toBe('Price not found');
    expect(billingProblemOfError(new Error('Network Error')).message).toBeNull();
    expect(billingProblemOfError(null).message).toBeNull();
  });
});
