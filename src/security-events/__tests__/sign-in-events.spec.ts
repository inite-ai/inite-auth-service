import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { HttpException } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AuthController } from '../../auth/auth.controller';
import { FederationController } from '../../auth/federation/federation.controller';
import { OtpController } from '../../auth/otp/otp.controller';
import { PasskeyController } from '../../auth/passkey.controller';
import { SamlController } from '../../auth/saml/saml.controller';
import { TelegramAuthController } from '../../auth/telegram/telegram-auth.controller';
import { WalletAuthController } from '../../auth/wallet/wallet-auth.controller';
import { AllExceptionsFilter } from '../../common/all-exceptions.filter';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../security-events.test-fixture';
import { noteAttempt } from '../attempt';
import { ATTEMPT_ROUTES } from '../attempt-routes';
import { requestContext } from '../../common/request-context';

const SIGN_IN_ROUTES = Object.fromEntries(
  Object.entries(ATTEMPT_ROUTES).filter(([, route]) => route.signIn),
);
import { SignInEventsInterceptor } from '../sign-in-events.interceptor';

const CONTROLLERS: Record<string, { prototype: object }> = {
  AuthController,
  FederationController,
  OtpController,
  PasskeyController,
  SamlController,
  TelegramAuthController,
  WalletAuthController,
};

interface Session {
  userId?: string;
  authAt?: number;
  amr?: string[];
}

class LoginController {
  login(): void {}
  other(): void {}
}

describe('sign-in success and refusal, per door', () => {
  let captured: CapturedSecurityEvents;
  const interceptor = new SignInEventsInterceptor();
  beforeEach(() => {
    captured = captureSecurityEvents();
  });
  afterEach(() => captured.restore());

  /** Runs `handler` as the named route would, behind the interceptor. */
  const run = async (
    route: string,
    req: { session?: Session; body?: unknown; query?: unknown; params?: unknown },
    handler: () => unknown,
  ): Promise<unknown> => {
    const [cls, method] = route.split('.') as [string, string];
    const context = {
      getType: () => 'http',
      getClass: () => ({ name: cls }),
      getHandler: () => ({ name: method }),
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    const next: CallHandler = {
      handle: () => {
        try {
          return of(handler());
        } catch (error) {
          return throwError(() => error);
        }
      },
    };
    // As behind the request-context middleware: what the request notes is kept on its context.
    return requestContext.run({ requestId: 'req-1' }, () =>
      lastValueFrom(interceptor.intercept(context, next)),
    );
  };

  describe('the table of sign-in handlers', () => {
    it.each(Object.keys(SIGN_IN_ROUTES))('%s is a real route handler', (key) => {
      const [cls, method] = key.split('.') as [string, string];
      const controller = CONTROLLERS[cls];
      expect(controller).toBeDefined();
      const handler = (controller!.prototype as Record<string, object | undefined>)[method];
      expect(typeof handler).toBe('function');
      expect(Reflect.hasMetadata(METHOD_METADATA, handler!)).toBe(true);
    });

    it('names every door a person can sign in through', () => {
      expect([...new Set(Object.values(SIGN_IN_ROUTES).map((r) => r.door))].sort()).toEqual([
        'email-code',
        'federation',
        'magic-link',
        'passkey',
        'password',
        'password-reset',
        'saml',
        'telegram',
        'wallet',
      ]);
    });
  });

  it('a handler that binds the session signed somebody in: door, account, client, factors', async () => {
    const session: Session = {};
    await run(
      'AuthController.loginWithPassword',
      { session, body: { email: 'someone@example.test', clientId: 'shop' } },
      () => {
        Object.assign(session, { userId: 'u1', authAt: 1_700_000_000_000, amr: ['pwd'] });
        return { user: { id: 'u1' } };
      },
    );
    expect(captured.records).toEqual([
      expect.objectContaining({
        event: 'signin.succeeded',
        outcome: 'success',
        door: 'password',
        subjectUserId: 'u1',
        actorKind: 'person',
        actorUserId: 'u1',
        clientId: 'shop',
        details: expect.objectContaining({ amr: ['pwd'], emailDomain: 'example.test' }),
      }),
    ]);
    expect(captured.lines[0]).not.toContain('someone@');
  });

  it('signing in again as the same account is a sign-in: the stamp is new', async () => {
    const session: Session = { userId: 'u1', authAt: 1 };
    await run('PasskeyController.verifyAuthentication', { session }, () => {
      session.authAt = 2;
    });
    expect(captured.records).toEqual([
      expect.objectContaining({ event: 'signin.succeeded', door: 'passkey' }),
    ]);
  });

  it('a handler that returns without binding the session (a second factor still to come) is not a sign-in', async () => {
    await run('AuthController.loginWithPassword', { session: {} }, () => ({ requires2FA: true }));
    await run('AuthController.loginWithPassword', { session: { userId: 'u1', authAt: 5 } }, () => ({
      requires2FA: true,
    }));
    expect(captured.records).toEqual([]);
  });

  it('a handler that answers with a code and binds no session signed somebody in by returning', async () => {
    await run('TelegramAuthController.webapp', {}, () => ({ code: 'c' }));
    expect(captured.records).toEqual([
      expect.objectContaining({ event: 'signin.succeeded', door: 'telegram', subjectUserId: null }),
    ]);
  });

  it('and names the account the handler noted, as the Mini App sign-in does', async () => {
    await run('TelegramAuthController.webapp', {}, () => {
      noteAttempt({ userId: 'u-telegram' });
      return { code: 'c' };
    });
    expect(captured.records).toEqual([
      expect.objectContaining({ event: 'signin.succeeded', door: 'telegram', subjectUserId: 'u-telegram' }),
    ]);
  });

  it('a refusal names the door and a reason code; the address tried is a hash and a domain', async () => {
    const refusal = new UnauthorizedException('Invalid credentials for someone@example.test');
    await expect(
      run(
        'AuthController.loginWithPassword',
        { session: {}, body: { email: 'Someone@Example.test', password: 'hunter2' } },
        () => {
          throw refusal;
        },
      ),
    ).rejects.toBe(refusal);
    expect(captured.records).toEqual([
      expect.objectContaining({
        event: 'signin.refused',
        outcome: 'refused',
        door: 'password',
        reason: 'bad_credentials',
        subjectUserId: null,
        details: {
          identifierHash: expect.stringMatching(/^[0-9a-f]{32}$/),
          emailDomain: 'example.test',
          identifierKind: 'email',
        },
      }),
    ]);
    expect(captured.lines[0]).not.toMatch(/someone@|hunter2|Invalid credentials/i);
  });

  it('an OAuth-shaped refusal keeps its code as the reason', async () => {
    await expect(
      run('OtpController.verifyLogin', { session: {} }, () => {
        throw new ForbiddenException({
          error: 'account_disabled',
          error_description: 'This account is disabled',
        });
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(captured.records[0]).toMatchObject({ door: 'email-code', reason: 'account_disabled' });
  });

  it('the provider of a federated or SAML sign-in is kept when the route names one', async () => {
    const session: Session = {};
    await run('FederationController.callback', { session, params: { provider: 'github' } }, () => {
      Object.assign(session, { userId: 'u1', authAt: 9 });
    });
    await expect(
      run('SamlController.acs', { session: {}, params: { slug: '../../etc\npasswd' } }, () => {
        throw new HttpException('bad', 400);
      }),
    ).rejects.toBeDefined();
    expect(captured.records[0]).toMatchObject({
      door: 'federation',
      details: { provider: 'github' },
    });
    expect(captured.records[1]).toMatchObject({ door: 'saml', reason: 'invalid_request', details: null });
  });

  it('a failure of the server is not a refusal of the person', async () => {
    await expect(
      run('AuthController.loginWithPassword', { session: {} }, () => {
        throw new Error('db down');
      }),
    ).rejects.toThrow('db down');
    await expect(
      run('AuthController.loginWithPassword', { session: {} }, () => {
        throw new HttpException('unavailable', 503);
      }),
    ).rejects.toBeDefined();
    expect(captured.records).toEqual([]);
  });

  it('a handler that is not in the table is left alone', async () => {
    const session: Session = {};
    await run('LoginController.other', { session }, () => {
      Object.assign(session, { userId: 'u1', authAt: 9 });
    });
    expect(new LoginController().other()).toBeUndefined();
    expect(captured.records).toEqual([]);
  });

  it('a 403 the interceptor described is not described again as a policy refusal by the filter', async () => {
    const req = { method: 'POST', url: '/x', route: { path: '/v1/auth/otp/verify' }, session: {} };
    const refusal = new ForbiddenException({ error: 'account_disabled' });
    await expect(
      run('OtpController.verifyLogin', req, () => {
        throw refusal;
      }),
    ).rejects.toBe(refusal);
    const filter = new AllExceptionsFilter({
      reply: jest.fn(),
      isHeadersSent: () => false,
      end: jest.fn(),
    } as never);
    const res = { status: () => res, type: () => res, send: jest.fn() };
    filter.catch(refusal, {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
      getArgByIndex: (i: number) => [req, res][i],
    } as never);
    expect(captured.records.map((r) => r.event)).toEqual(['signin.refused']);
  });
});
