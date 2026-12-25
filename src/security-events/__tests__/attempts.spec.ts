import {
  CallHandler,
  ExecutionContext,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import snapshot from '../../access/access-policy.snapshot.json';
import { refusal } from '../../common/problem/refusal';
import { REFUSAL_REASONS } from '../../common/problem/refusal-reasons';
import { requestContext } from '../../common/request-context';
import { noteAttempt } from '../attempt';
import { ATTEMPT_ROUTES, ATTEMPT_ROUTE_DOORS } from '../attempt-routes';
import { securityEventFromAudit } from '../audit-mapping';
import { SECURITY_EVENTS, type SecurityEventRecord } from '../catalogue';
import { emitSecurityEvent } from '../emit';
import { reportHttpRefusal } from '../http-refusal';
import { configureIdentifierHashKey, emailRef, plainRef } from '../identifier-hash';
import { closedReason, reasonAtCredentialDoor, reasonOfRefusal } from '../reasons';
import { toSecurityEventRecord } from '../security-event-record';
import { captureSecurityEvents, type CapturedSecurityEvents } from '../security-events.test-fixture';
import { SignInEventsInterceptor } from '../sign-in-events.interceptor';

const ADDRESS = 'Target.Person+tag@Example.TEST';

let captured: CapturedSecurityEvents;
beforeEach(() => {
  configureIdentifierHashKey('unit-test-secret-not-a-real-one');
  captured = captureSecurityEvents();
});
afterEach(() => captured.restore());

const interceptor = new SignInEventsInterceptor();

interface Req {
  body?: unknown;
  session?: Record<string, unknown>;
  user?: unknown;
  method?: string;
  route?: { path: string };
}

/** One request through the interceptor, inside its own request context, from the given address. */
async function request(route: string, req: Req, handler: () => unknown, ip = '203.0.113.7'): Promise<unknown> {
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
  return requestContext.run({ requestId: 'r', ip }, () =>
    lastValueFrom(interceptor.intercept(context, next)).catch((error: unknown) => error),
  );
}

describe('the identifier of an attempt', () => {
  it('is a keyed hash and a domain: one mailbox, one hash, and never the address', () => {
    const ref = emailRef(ADDRESS);
    expect(ref).toEqual({
      identifierHash: expect.stringMatching(/^[0-9a-f]{32}$/),
      emailDomain: 'example.test',
    });
    expect(emailRef('target.person@example.test')).toEqual(ref);
    expect(emailRef('other.person@example.test')?.identifierHash).not.toBe(ref?.identifierHash);
    expect(JSON.stringify(ref)).not.toMatch(/target|person/i);
  });

  it('cannot be recomputed without the key', () => {
    const before = emailRef(ADDRESS)?.identifierHash;
    configureIdentifierHashKey('another-deployment-secret');
    expect(emailRef(ADDRESS)?.identifierHash).not.toBe(before);
    configureIdentifierHashKey('unit-test-secret-not-a-real-one');
    expect(emailRef(ADDRESS)?.identifierHash).toBe(before);
  });

  it('a wallet address is hashed the same way, whatever its case', () => {
    expect(plainRef('wallet', '0xAbC0000000000000000000000000000000000001')).toEqual(
      plainRef('wallet', '0xabc0000000000000000000000000000000000001'),
    );
    expect(plainRef('wallet', '')).toBeNull();
  });
});

describe('a refused sign-in says against which account and mailbox', () => {
  const refusedLogin = (userId: string | undefined, reason: 'unknown_account' | 'bad_credentials') =>
    request('AuthController.loginWithPassword', { body: { email: ADDRESS, password: 'never-recorded' } }, () => {
      noteAttempt({ userId });
      throw refusal(new UnauthorizedException('Invalid credentials'), 'bad_credentials', reason);
    });

  it('an account that exists is the subject of the refusal; the reason is the internal one', async () => {
    await refusedLogin('user-1', 'bad_credentials');
    expect(captured.records).toHaveLength(1);
    expect(captured.records[0]).toMatchObject({
      event: 'signin.refused',
      outcome: 'refused',
      door: 'password',
      reason: 'bad_credentials',
      subjectUserId: 'user-1',
      details: {
        identifierHash: emailRef(ADDRESS)?.identifierHash,
        emailDomain: 'example.test',
        identifierKind: 'email',
      },
    });
  });

  it('an address with no account has a hash, a domain and no subject', async () => {
    await refusedLogin(undefined, 'unknown_account');
    expect(captured.records[0]).toMatchObject({
      reason: 'unknown_account',
      subjectUserId: null,
      details: { identifierHash: emailRef(ADDRESS)?.identifierHash, emailDomain: 'example.test' },
    });
  });

  it('what the caller is thrown is the same in both cases', async () => {
    const known = (await refusedLogin('user-1', 'bad_credentials')) as HttpException;
    const unknown = (await refusedLogin(undefined, 'unknown_account')) as HttpException;
    expect([unknown.getStatus(), unknown.getResponse()]).toEqual([known.getStatus(), known.getResponse()]);
  });

  it('neither the address nor the password is in the row or its log line', async () => {
    await refusedLogin('user-1', 'bad_credentials');
    const written = JSON.stringify([captured.records, captured.lines]);
    expect(written).not.toMatch(/target\.person|never-recorded/i);
  });
});

describe('doors that answer the same to everybody', () => {
  it('a link that was not sent is a refused challenge with the noted reason', async () => {
    await request('AuthController.sendMagicLink', { body: { email: ADDRESS } }, () => {
      noteAttempt({ userId: 'user-1', reason: 'mail_budget' });
      return { success: true };
    });
    expect(captured.records).toHaveLength(1);
    expect(captured.records[0]).toMatchObject({
      event: 'signin.challenge_refused',
      door: 'magic-link',
      reason: 'mail_budget',
      subjectUserId: 'user-1',
      details: { emailDomain: 'example.test' },
    });
  });

  it('a link that was sent is an issued challenge', async () => {
    await request('AuthController.sendMagicLink', { body: { email: ADDRESS } }, () => ({ success: true }));
    expect(captured.records.map((r) => [r.event, r.door, r.outcome])).toEqual([
      ['signin.challenge_issued', 'magic-link', 'success'],
    ]);
  });

  it('a reset asked for an unknown address is refused inside and nowhere else', async () => {
    const answer = await request('AuthController.requestPasswordReset', { body: { email: ADDRESS } }, () => {
      noteAttempt({ reason: 'unknown_account' });
      return { success: true };
    });
    expect(answer).toEqual({ success: true });
    expect(captured.records[0]).toMatchObject({
      event: 'password_reset.refused',
      reason: 'unknown_account',
      subjectUserId: null,
    });
  });

  it('a sign-up for an address that has an account names the account', async () => {
    await request('AuthController.registerWithPassword', { body: { email: ADDRESS } }, () => {
      noteAttempt({ userId: 'user-1', reason: 'address_taken' });
      return { success: true };
    });
    expect(captured.records[0]).toMatchObject({
      event: 'signup.refused',
      door: 'password',
      reason: 'address_taken',
      subjectUserId: 'user-1',
    });
  });
});

describe('one request, one row about its attempt', () => {
  it('a sign-up limit already recorded is not recorded again by the door', async () => {
    await request('OtpController.verifyLogin', { body: { email: ADDRESS } }, () => {
      emitSecurityEvent({
        event: 'signup.refused',
        door: 'email-code',
        reason: 'verified_domain_limit',
        details: { emailDomain: 'example.test', limit: 3 },
      });
      throw new HttpException({ error: 'try_later', statusCode: 429 }, 429);
    });
    expect(captured.records).toHaveLength(1);
    // The limit's own row also says whose mailbox was turned away, as a hash.
    expect(captured.records[0]).toMatchObject({
      event: 'signup.refused',
      reason: 'verified_domain_limit',
      details: { identifierHash: emailRef(ADDRESS)?.identifierHash, emailDomain: 'example.test' },
    });
  });

  it('a passkey the server did not accept is recorded once, as passkey.refused', async () => {
    const req = { user: { userId: 'user-9' } };
    await request('PasskeyController.verifyRegistration', req, () => {
      emitSecurityEvent({
        event: 'passkey.refused',
        door: 'passkey',
        subjectUserId: 'user-9',
        actor: { kind: 'person', userId: 'user-9' },
        reason: 'challenge_expired',
      });
      throw new UnauthorizedException('This passkey request expired or was already used. Try again.');
    });
    expect(captured.records).toHaveLength(1);
    expect(captured.records[0]).toMatchObject({
      event: 'passkey.refused',
      reason: 'challenge_expired',
      subjectUserId: 'user-9',
    });
  });

  it('a passkey added or removed is not recorded a second time by the door', async () => {
    // `passkey.added` / `passkey.removed` are written where the change happens.
    const req = { user: { userId: 'user-9' } };
    await request('PasskeyController.verifyRegistration', req, () => ({ verified: true }));
    await request('PasskeyController.deletePasskey', req, () => ({ success: true }));
    expect(captured.records).toHaveLength(0);
    // A refusal nothing more specific described is still the door's own row.
    await request('PasskeyController.deletePasskey', req, () => {
      throw new HttpException({ error: 'conflict', statusCode: 409 }, 409);
    });
    expect(captured.records).toHaveLength(1);
    expect(captured.records[0]).toMatchObject({
      event: 'credential.change_refused',
      reason: 'conflict',
      subjectUserId: 'user-9',
    });
  });

  it('1000 refused requests from 1000 networks write 1000 rows', async () => {
    for (let i = 0; i < 1000; i += 1) {
      await request(
        'AuthController.loginWithPassword',
        { body: { email: `p${i}@example.test` } },
        () => {
          throw new UnauthorizedException('Invalid credentials');
        },
        `198.${18 + (i >> 8)}.${i & 255}.9`,
      );
    }
    expect(captured.records).toHaveLength(1000);
  });

  it('one network past 120 a minute is counted and no longer written', async () => {
    const counted: SecurityEventRecord[] = [];
    captured.restore();
    captured = captureSecurityEvents({ count: (record) => void counted.push(record) });
    for (let i = 0; i < 300; i += 1) {
      await request('AuthController.loginWithPassword', { body: { email: ADDRESS } }, () => {
        throw new UnauthorizedException('Invalid credentials');
      });
    }
    expect(counted).toHaveLength(300);
    expect(captured.records).toHaveLength(120);
  });
});

describe('a rate limit a guard applied before the handler', () => {
  it('says at which door and against which identifier', () => {
    const req = {
      method: 'POST',
      route: { path: '/v1/auth/otp/request' },
      body: { email: ADDRESS },
    };
    requestContext.run({ requestId: 'r', ip: '203.0.113.9' }, () =>
      reportHttpRefusal(req, new HttpException({ error: 'ip_flood', statusCode: 429 }, 429)),
    );
    expect(captured.records[0]).toMatchObject({
      event: 'rate_limit.hit',
      door: 'email-code',
      reason: 'rate_limited',
      details: { identifierHash: emailRef(ADDRESS)?.identifierHash, emailDomain: 'example.test' },
    });
  });
});

describe('credentials and sessions of a signed-in person', () => {
  it('a password change is recorded for the caller, and a refused one with its reason', async () => {
    const req = { user: { userId: 'user-9' } };
    await request('IdentityController.changePassword', req, () => ({ success: true }));
    await request('IdentityController.changePassword', req, () => {
      throw refusal(new UnauthorizedException('Current password is incorrect'), 'bad_credentials');
    });
    expect(captured.records.map((r) => [r.event, r.reason, r.subjectUserId, r.details])).toEqual([
      ['credential.changed', null, 'user-9', { kind: 'password', action: 'changed' }],
      ['credential.change_refused', 'bad_credentials', 'user-9', { kind: 'password', action: 'changed' }],
    ]);
  });

  it('ending sessions says whose and how many', async () => {
    await request('SessionController.revokeAllSessions', { user: { userId: 'user-9' } }, () => ({}));
    expect(captured.records[0]).toMatchObject({
      event: 'session.revoked',
      subjectUserId: 'user-9',
      actorKind: 'person',
      details: { scope: 'all' },
    });
  });
});

describe('reasons are a closed set', () => {
  it('older names and statuses are brought to it; anything else is `other`', () => {
    expect(closedReason('email_domain_refused')).toBe('disposable_domain');
    expect(closedReason('signup_rate_limited')).toBe('signup_global_limit');
    expect(closedReason('subnet_rate_limited')).toBe('subnet_limit');
    expect(closedReason('http_401')).toBe('unauthenticated');
    expect(closedReason('http_418')).toBe('other');
    expect(closedReason('someone@example.test said no')).toBe('other');
    expect(closedReason(undefined)).toBeNull();
  });

  it('a bare 401 at a credential door is a credential that did not match', () => {
    expect(reasonOfRefusal(new UnauthorizedException())).toBe('unauthenticated');
    expect(reasonAtCredentialDoor(new UnauthorizedException())).toBe('bad_credentials');
  });

  it('whatever reason an event is given, its row carries one of the set', () => {
    for (const raw of ['bad_credentials', 'http_400', 'http_401', 'whatever', 'invalid_credentials']) {
      const record = toSecurityEventRecord({ event: 'signin.refused', door: 'password', reason: raw });
      expect(REFUSAL_REASONS).toContain(record.reason);
    }
  });
});

describe('the table of credential routes', () => {
  const handlers = new Set(Object.values(snapshot as Record<string, { handler: string }>).map((r) => r.handler));

  it.each(Object.keys(ATTEMPT_ROUTES))('%s is a route of the access snapshot', (key) => {
    expect(handlers).toContain(key);
  });

  it('every event it names is in the catalogue, and a door has a route', () => {
    for (const route of Object.values(ATTEMPT_ROUTES)) {
      for (const name of [route.ok, route.refused]) if (name) expect(SECURITY_EVENTS[name]).toBeDefined();
    }
    expect(ATTEMPT_ROUTE_DOORS['POST /v1/auth/password/login']).toBe('password');
    expect(ATTEMPT_ROUTE_DOORS['POST /v1/auth/otp/request']).toBe('email-code');
  });
});

describe('who a token event is by', () => {
  const record = (entry: Parameters<typeof securityEventFromAudit>[0]) =>
    toSecurityEventRecord(securityEventFromAudit(entry)!);

  it('client_credentials is a machine, never anonymous', () => {
    expect(
      record({ event: 'token.issued.client_credentials', clientId: 'svc', audience: 'https://api', success: true }),
    ).toMatchObject({
      event: 'token.issued',
      actorKind: 'machine',
      actorClientId: 'svc',
      subjectUserId: null,
      audience: 'https://api',
      details: { grant: 'client_credentials' },
    });
  });

  it('a grant bound to a person names the person, the client and the audience', () => {
    expect(
      record({
        event: 'token.issued.authorization_code',
        clientId: 'app',
        success: true,
        principal: { userId: 'user-1', audience: 'https://api' },
      }),
    ).toMatchObject({
      actorKind: 'person',
      actorUserId: 'user-1',
      actorClientId: 'app',
      subjectUserId: 'user-1',
      audience: 'https://api',
      details: { grant: 'authorization_code' },
    });
    expect(
      record({ event: 'token.refreshed', clientId: 'app', success: true, principal: { userId: 'user-1' } }),
    ).toMatchObject({ actorKind: 'person', subjectUserId: 'user-1', details: { grant: 'refresh_token' } });
  });

  it('an agent acting for a person says both', () => {
    expect(
      record({
        event: 'token.issued.token_exchange',
        clientId: 'agent-client',
        success: true,
        metadata: { agentId: 'agent-1', userId: 'user-1', grantId: 'g1' },
      }),
    ).toMatchObject({
      actorKind: 'agent',
      actorAgentId: 'agent-1',
      onBehalfOfUserId: 'user-1',
      grantId: 'g1',
      subjectUserId: 'user-1',
    });
  });

  it('a refusal names the client that asked, the grant and a reason of the set', () => {
    expect(
      record({
        event: 'token.failed.invalid_credentials',
        clientId: 'svc',
        success: false,
        metadata: { grantType: 'client_credentials' },
      }),
    ).toMatchObject({
      event: 'token.refused',
      reason: 'invalid_client',
      actorKind: 'machine',
      actorClientId: 'svc',
      details: { grant: 'client_credentials' },
    });
    expect(record({ event: 'token.failed.unsupported_grant', success: false })).toMatchObject({
      reason: 'unsupported_grant_type',
      actorKind: 'anonymous',
    });
  });
});
