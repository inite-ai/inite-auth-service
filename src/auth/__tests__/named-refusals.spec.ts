import { type ExecutionContext, HttpException } from '@nestjs/common';
import { problemDocument } from '../../common/problem/problem';
import { refusalMark } from '../../common/problem/refusal';
import { AgentsController } from '../../oauth/agents.controller';
import { reasonAtCredentialDoor } from '../../security-events/reasons';
import { FederationService } from '../federation/federation.service';
import { MailPreferenceService } from '../mail-preference.service';
import { passkeyNotFound } from '../passkey-errors';
import { requirePersonId } from '../require-person';
import { assertTokenAcceptedHere } from '../token-use';

/**
 * A refusal that was a bare exception with a sentence now also names its
 * problem code (common/problem/refusal.ts). Naming it changes nothing a
 * caller is sent: the status, the body and its text are what they were. What
 * each one pins here is the code, the reason of its security event, and that
 * `statusCode`, `message` and `error` are still in the answer.
 */
const caught = async (work: () => unknown): Promise<HttpException> => {
  try {
    await work();
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('nothing was refused');
};

interface Expected {
  status: number;
  message: string;
  error: string;
  code: string;
  reason?: string;
}

function expectRefusal(error: HttpException, want: Expected): void {
  expect(refusalMark(error)).toEqual({ code: want.code, reason: want.reason ?? want.code });
  // The exception's own body is Nest's, as before the code was named.
  expect(error.getResponse()).toEqual({ statusCode: want.status, message: want.message, error: want.error });
  expect(problemDocument(error)).toMatchObject({
    status: want.status,
    body: {
      statusCode: want.status,
      message: want.message,
      error: want.error,
      status: want.status,
      detail: want.message,
      code: want.code,
    },
  });
}

const context = { getHandler: () => () => undefined, getClass: () => class {} } as unknown as ExecutionContext;

describe('refusals that name their problem code', () => {
  it('no person behind the request: 401 unauthenticated', async () => {
    const want = { status: 401, message: 'Authentication as a person is required', error: 'Unauthorized', code: 'unauthenticated' };
    expectRefusal(await caught(() => requirePersonId({ kind: 'machine', clientId: 'svc' })), want);
    expectRefusal(await caught(() => requirePersonId({ kind: 'user', userId: '' })), want);
  });

  it('a token that is not a credential at this route: 401 unauthenticated', async () => {
    const machine = { kind: 'machine', clientId: 'svc' } as never;
    expectRefusal(await caught(() => assertTokenAcceptedHere(context, machine, { machines: false })), {
      status: 401,
      message: 'user access token required',
      error: 'Unauthorized',
      code: 'unauthenticated',
    });
    const elsewhere = { kind: 'user', userId: 'u1', tokenUse: 'access' } as never;
    expectRefusal(await caught(() => assertTokenAcceptedHere(context, elsewhere, { machines: true })), {
      status: 401,
      message: 'This token was not issued for this server',
      error: 'Unauthorized',
      code: 'unauthenticated',
    });
  });

  it('a passkey that is not the account’s: 400 invalid_request', () => {
    expectRefusal(passkeyNotFound(), {
      status: 400,
      message: 'Passkey not found',
      error: 'Bad Request',
      code: 'invalid_request',
    });
  });

  describe('the provider redirect', () => {
    const service = (stored: string | null) =>
      new FederationService(
        {} as never,
        { getDel: async () => stored } as never,
        {} as never,
        { resolveConfig: (id: string) => ({ id }) } as never,
      );

    it('a provider that answered with an error: 401, with the reason provider_refused', async () => {
      const error = await caught(() => service(null).handleCallback('github', { error: 'access_denied' }));
      expectRefusal(error, {
        status: 401,
        message: 'Provider returned error: access_denied',
        error: 'Unauthorized',
        code: 'unauthenticated',
        reason: 'provider_refused',
      });
      expect(reasonAtCredentialDoor(error)).toBe('provider_refused');
    });

    it('a state nobody issued, or one issued for another provider: 401, with the reason state_mismatch', async () => {
      const unknown = await caught(() => service(null).handleCallback('github', { code: 'c', state: 's' }));
      expectRefusal(unknown, {
        status: 401,
        message: 'Invalid or expired state',
        error: 'Unauthorized',
        code: 'unauthenticated',
        reason: 'state_mismatch',
      });
      const other = await caught(() =>
        service(JSON.stringify({ provider: 'google' })).handleCallback('github', { code: 'c', state: 's' }),
      );
      expectRefusal(other, {
        status: 401,
        message: 'State/provider mismatch',
        error: 'Unauthorized',
        code: 'unauthenticated',
        reason: 'state_mismatch',
      });
      // The reason never reaches the answer.
      expect(JSON.stringify(problemDocument(other))).not.toContain('state_mismatch');
    });
  });

  it('a "this wasn’t me" link that no longer works: 400 invalid_code', async () => {
    const service = new MailPreferenceService(
      {} as never,
      {} as never,
      { redeem: async () => null } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    expectRefusal(await caught(() => service.notMe('spent')), {
      status: 400,
      message: 'This link is no longer valid',
      error: 'Bad Request',
      code: 'invalid_code',
      reason: 'token_invalid',
    });
  });

  it('an agent nobody registered is 404 not_found, a disconnected one 410 gone', async () => {
    const res = { setHeader: jest.fn() } as never;
    const none = new AgentsController({ document: async () => null } as never);
    expectRefusal(await caught(() => none.didDocument('a1', res)), {
      status: 404,
      message: 'No such agent',
      error: 'Not Found',
      code: 'not_found',
    });
    const retired = new AgentsController({ document: async () => ({ deactivated: true }) } as never);
    expectRefusal(await caught(() => retired.didDocument('a1', res)), {
      status: 410,
      message: 'This agent was disconnected',
      error: 'Gone',
      code: 'gone',
    });
  });
});
