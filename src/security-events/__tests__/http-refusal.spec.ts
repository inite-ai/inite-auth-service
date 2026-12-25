import {
  ArgumentsHost,
  BadRequestException,
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { AllExceptionsFilter } from '../../common/all-exceptions.filter';
import { requestContext } from '../../common/request-context';
import { routeTemplate } from '../http-refusal';
import { reasonOfRefusal as refusalReason } from '../reasons';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../security-events.test-fixture';

/**
 * Policy refusals (403) and rate-limit hits (429) are security events,
 * recorded where every refusal passes: the exception filter. The response
 * is whatever it was before.
 */
describe('a refused request is a security event', () => {
  let captured: CapturedSecurityEvents;
  let reply: jest.Mock;
  let filter: AllExceptionsFilter;
  beforeEach(() => {
    captured = captureSecurityEvents();
    reply = jest.fn();
    filter = new AllExceptionsFilter({
      reply,
      isHeadersSent: () => false,
      end: jest.fn(),
    } as never);
  });
  afterEach(() => captured.restore());

  const through = (req: Record<string, unknown>, exception: unknown): void => {
    // The response as the filter uses it; what is sent is handed to `reply`.
    const res = {
      code: 0,
      status(code: number) {
        this.code = code;
        return this;
      },
      type() {
        return this;
      },
      send(text: string) {
        reply(this, JSON.parse(text), this.code);
      },
    };
    const args = [req, res];
    requestContext.run({ requestId: 'req-9', ip: '203.0.113.9' }, () =>
      filter.catch(exception, {
        switchToHttp: () => ({ getRequest: () => req, getResponse: () => args[1] }),
        getArgByIndex: (i: number) => args[i],
      } as unknown as ArgumentsHost),
    );
  };
  const adminRoute = {
    method: 'GET',
    url: '/v1/admin/users/6f1c2f0e?email=someone@example.test',
    originalUrl: '/v1/admin/users/6f1c2f0e?email=someone@example.test',
    route: { path: '/v1/admin/users/:userId' },
  };

  it('a 403 is a policy refusal: the route as declared, who was refused, a reason code', () => {
    through(
      { ...adminRoute, user: { kind: 'user', userId: 'u1', clientId: 'shop' } },
      new ForbiddenException('Superadmin access required'),
    );
    expect(captured.records).toEqual([
      expect.objectContaining({
        event: 'policy.refused',
        outcome: 'refused',
        reason: 'forbidden',
        actorKind: 'person',
        actorUserId: 'u1',
        subjectUserId: 'u1',
        clientId: 'shop',
        ip: '203.0.113.9',
        requestId: 'req-9',
        details: { route: 'GET /v1/admin/users/:userId' },
      }),
    ]);
    // Neither the URL that was sent nor the message is in it.
    expect(captured.lines[0]).not.toMatch(/6f1c2f0e|someone@|Superadmin/);
    expect(reply.mock.calls[0]![2]).toBe(403);
  });

  it('a machine principal is named by its client', () => {
    through(
      { ...adminRoute, user: { kind: 'machine', clientId: 'ops-tool' } },
      new ForbiddenException(),
    );
    expect(captured.records[0]).toMatchObject({
      actorKind: 'machine',
      actorClientId: 'ops-tool',
      actorUserId: null,
    });
  });

  it('a 429 is a rate-limit hit on that route', () => {
    through(
      { method: 'POST', route: { path: '/v1/auth/password/login' } },
      new HttpException('Too Many Requests', 429),
    );
    expect(captured.records).toEqual([
      expect.objectContaining({
        event: 'rate_limit.hit',
        reason: 'rate_limited',
        actorKind: 'anonymous',
        details: { bucket: 'POST /v1/auth/password/login' },
      }),
    ]);
    expect(reply.mock.calls[0]![2]).toBe(429);
  });

  it('a 429 answered before any guard read the token names the account of the browser session', () => {
    through(
      {
        method: 'POST',
        route: { path: '/v1/auth/identity/email/resend-verification' },
        session: { userId: 'u-signed-in' },
      },
      new HttpException('Too Many Requests', 429),
    );
    expect(captured.records).toEqual([
      expect.objectContaining({
        event: 'rate_limit.hit',
        actorKind: 'person',
        actorUserId: 'u-signed-in',
        // Whose account a refusal is about is not said by who made the request.
        subjectUserId: null,
        details: { bucket: 'POST /v1/auth/identity/email/resend-verification' },
      }),
    ]);
  });

  it('other statuses and unknown errors are not security events here', () => {
    through(adminRoute, new BadRequestException({ error: 'invalid_grant' }));
    through(adminRoute, new UnauthorizedException());
    through(adminRoute, new Error('boom'));
    expect(captured.records).toEqual([]);
    expect(reply).toHaveBeenCalledTimes(3);
  });

  it('the reason is one of the closed set: a known code of the body, else the status; never the message', () => {
    expect(
      refusalReason(new ForbiddenException({ error: 'consent_required', error_description: 'x' })),
    ).toBe('access_denied');
    expect(refusalReason(new ForbiddenException({ error: 'insufficient_scope' }))).toBe('insufficient_scope');
    expect(
      refusalReason(new ForbiddenException({ error: 'Not A Code, someone@example.test' })),
    ).toBe('forbidden');
    expect(refusalReason(new ForbiddenException('free text'))).toBe('forbidden');
    expect(refusalReason(new Error('x'))).toBe('internal');
  });

  it('a request that matched no route has no URL to record', () => {
    expect(routeTemplate({ method: 'GET' })).toBe('GET unmatched');
    expect(routeTemplate({})).toBe('GET unmatched');
  });
});
