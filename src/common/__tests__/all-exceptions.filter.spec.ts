import { LEGACY_MEMBERS } from '../problem/problem';
import {
  ArgumentsHost,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import * as common from '@nestjs/common';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AllExceptionsFilter } from '../all-exceptions.filter';
import { isProblemCode, problemCodeForStatus } from '../problem/problem-codes';
import { resetSecurityEventSinks } from '../../security-events/emit';
import snapshot from '../../access/access-policy.snapshot.json';

interface Sent {
  via: 'adapter' | 'problem';
  status: number;
  contentType?: string;
  body: Record<string, unknown>;
}

/** One error through the filter, and what left: by Nest's adapter (untouched) or as a problem document. */
function send(url: string, exception: unknown, method = 'POST', legacy = true): Sent {
  let sent: Sent | undefined;
  const reply = (_res: unknown, body: Record<string, unknown>, status: number): void => {
    sent = { via: 'adapter', status, body };
  };
  const filter = new AllExceptionsFilter(
    { reply, isHeadersSent: () => false, end: jest.fn() } as never,
    () => legacy,
  );
  const res = {
    headersSent: false,
    code: 0,
    contentType: '',
    status(code: number) {
      this.code = code;
      return this;
    },
    type(value: string) {
      this.contentType = value;
      return this;
    },
    send(text: string) {
      sent = {
        via: 'problem',
        status: this.code,
        contentType: this.contentType,
        body: JSON.parse(text) as Record<string, unknown>,
      };
      return this;
    },
  };
  const req = { method, url, originalUrl: url };
  const args = [req, res];
  filter.catch(exception, {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    // BaseExceptionFilter reads the response via getArgByIndex(1).
    getArgByIndex: (i: number) => args[i],
  } as unknown as ArgumentsHost);
  if (!sent) throw new Error('nothing was sent');
  return sent;
}

beforeAll(() => {
  resetSecurityEventSinks({ write: () => undefined });
  // The filter logs every 5xx with its stack; this suite sends hundreds on purpose.
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterAll(() => {
  resetSecurityEventSinks();
  jest.restoreAllMocks();
});

// The `type` of a problem starts with FRONTEND_URL (problem.ts). These
// expectations state the default, so a value set where the suite runs (the
// dev container sets one) is put aside for this file.
const ambientFrontendUrl = process.env.FRONTEND_URL;
beforeAll(() => {
  delete process.env.FRONTEND_URL;
});
afterAll(() => {
  if (ambientFrontendUrl !== undefined) process.env.FRONTEND_URL = ambientFrontendUrl;
});

describe('AllExceptionsFilter on a protocol endpoint', () => {
  it('passes an OAuth RFC error body through unchanged with its status', () => {
    const sent = send('/v1/oauth/token', new BadRequestException({ error: 'invalid_grant' }));
    expect(sent).toEqual({ via: 'adapter', status: 400, body: { error: 'invalid_grant' } });
  });

  it('preserves a custom HttpException status (e.g. 401)', () => {
    const sent = send('/v1/oauth/introspect', new HttpException({ error: 'invalid_token' }, 401));
    expect(sent).toEqual({ via: 'adapter', status: 401, body: { error: 'invalid_token' } });
  });

  it('maps an unknown error to a generic 500 without leaking internals', () => {
    const sent = send('/v1/oauth/token', new Error('boom: db down'));
    expect(sent.status).toBe(500);
    expect(sent.body).toEqual({ statusCode: 500, message: 'Internal server error' });
  });
});

describe('AllExceptionsFilter on every other route', () => {
  it('answers a problem document that still carries the old members', () => {
    const sent = send('/v1/auth/password/login', new UnauthorizedException('Invalid credentials'));
    expect(sent).toEqual({
      via: 'problem',
      status: 401,
      contentType: 'application/problem+json',
      body: {
        statusCode: 401,
        message: 'Invalid credentials',
        error: 'Unauthorized',
        type: 'http://localhost:3000/docs/problems#unauthenticated',
        title: 'Authentication required',
        status: 401,
        detail: 'Invalid credentials',
        code: 'unauthenticated',
      },
    });
  });

  it('maps an unknown error to a generic 500 problem without leaking internals', () => {
    const sent = send('/v1/admin/users', new Error('boom: db down'), 'GET');
    expect(sent.status).toBe(500);
    expect(sent.body).toMatchObject({ statusCode: 500, message: 'Internal server error', code: 'internal' });
    expect(JSON.stringify(sent.body)).not.toContain('db down');
  });

  it('leaves a response that has already started to Nest', () => {
    // Headers sent: nothing more can be said, in either format.
    const filter = new AllExceptionsFilter({ reply: jest.fn(), isHeadersSent: () => true, end: jest.fn() } as never);
    const res = { headersSent: true, status: jest.fn(), type: jest.fn(), send: jest.fn() };
    const req = { method: 'GET', url: '/v1/auth/me', originalUrl: '/v1/auth/me' };
    filter.catch(new ForbiddenException(), {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
      getArgByIndex: (i: number) => [req, res][i],
    } as unknown as ArgumentsHost);
    expect(res.send).not.toHaveBeenCalled();
  });
});

/** The routes whose errors are a protocol's own: the OAuth tree, SCIM and discovery. */
const isProtocolRoute = (route: string): boolean => / \/(v1\/oauth|scim\/v2|\.well-known)\//.test(route);

describe('every route of the access snapshot answers an error in one of the two formats', () => {
  const routes = Object.keys(snapshot);
  const errors: Array<[string, () => unknown]> = [
    ['400', () => new BadRequestException('nope')],
    ['401', () => new UnauthorizedException()],
    ['403', () => new ForbiddenException({ error: 'access_denied', error_description: 'no' })],
    ['429', () => new HttpException('slow down', 429)],
    ['500', () => new Error('unexpected')],
  ];

  it('has routes to check', () => {
    expect(routes.length).toBeGreaterThan(150);
    expect(routes.filter(isProtocolRoute).length).toBeGreaterThan(20);
    expect(routes).toContain('POST /v1/oauth/token');
  });

  // PROBLEM_LEGACY_MEMBERS off: the same sweep, and the three old members are gone.
  it.each(routes)('%s, without the old members', (route) => {
    const [method = 'GET', template = '/'] = route.split(' ');
    const url = template.replace(/:[A-Za-z]+/g, 'x1');
    for (const [, make] of errors) {
      const exception = make();
      const sent = send(url, exception, method, false);
      if (isProtocolRoute(route)) {
        // A protocol error is the same in both modes.
        expect(sent).toEqual(send(url, make(), method, true));
        expect(sent.via).toBe('adapter');
        continue;
      }
      expect(sent.contentType).toBe('application/problem+json');
      expect(sent.body).toMatchObject({ status: sent.status });
      expect(isProblemCode(sent.body.code)).toBe(true);
      expect(typeof sent.body.detail).toBe('string');
      for (const member of LEGACY_MEMBERS) expect(sent.body).not.toHaveProperty(member);
    }
  });

  it('without the old members, what else a refusal carried stays', () => {
    const sent = send(
      '/v1/identity/password',
      new UnauthorizedException({ error: 'insufficient_user_authentication', message: 'm', max_age: 300 }),
      'POST',
      false,
    );
    expect(sent.body).toMatchObject({ code: 'insufficient_user_authentication', max_age: 300, detail: 'm' });
    expect(sent.body).not.toHaveProperty('error');
  });

  it.each(routes)('%s', (route) => {
    const [method = 'GET', template = '/'] = route.split(' ');
    const url = template.replace(/:[A-Za-z]+/g, 'x1');
    for (const [, make] of errors) {
      const exception = make();
      const sent = send(url, exception, method);
      if (isProtocolRoute(route)) {
        // Untouched: no problem member is added to a protocol error.
        expect(sent.via).toBe('adapter');
        expect(sent.body).not.toHaveProperty('type');
        expect(sent.body).not.toHaveProperty('code');
        continue;
      }
      expect(sent.via).toBe('problem');
      expect(sent.contentType).toBe('application/problem+json');
      expect(sent.body).toMatchObject({ status: sent.status });
      expect(sent.body.type).toBe(`http://localhost:3000/docs/problems#${String(sent.body.code)}`);
      expect(typeof sent.body.title).toBe('string');
      expect(isProblemCode(sent.body.code)).toBe(true);
      // The members a caller read before are still there.
      const before = exception instanceof HttpException ? exception.getResponse() : null;
      if (before && typeof before === 'object') expect(sent.body).toMatchObject(before);
      else expect(sent.body).toHaveProperty('statusCode', sent.status);
    }
  });
});

/** Every `.ts` file under a directory that is not a test. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.ts$/.test(name) && !/\.(spec|test-fixture)\.ts$/.test(name) ? [path] : [];
  });
}

describe('no status this server answers with lacks a problem code', () => {
  it('every exception class and every HttpStatus named in src/ has a catalogue code, never http_<status>', () => {
    const statuses = new Set<number>();
    for (const file of sources(join(__dirname, '..', '..'))) {
      const text = readFileSync(file, 'utf8');
      for (const [, name] of text.matchAll(/\bnew (\w+Exception)\(/g)) {
        const Ctor = (common as unknown as Record<string, unknown>)[name ?? ''];
        if (typeof Ctor !== 'function' || name === 'HttpException') continue;
        const built: unknown = new (Ctor as new () => unknown)();
        if (built instanceof HttpException) statuses.add(built.getStatus());
      }
      for (const [, name] of text.matchAll(/\bHttpStatus\.([A-Z_]+)\b/g)) {
        const status = (HttpStatus as unknown as Record<string, unknown>)[name ?? ''];
        if (typeof status === 'number' && status >= 400) statuses.add(status);
      }
    }
    expect(statuses.size).toBeGreaterThan(5);
    const uncoded = [...statuses].filter((status) => !isProblemCode(problemCodeForStatus(status)));
    expect(uncoded).toEqual([]);
  });
});
