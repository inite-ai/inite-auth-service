import type { NextFunction, Request, Response } from 'express';
import * as signature from 'cookie-signature';
import { CORS_OPTIONS, isCorsOriginAllowed } from '../cors-policy';
import { defaultThrottleTracker } from '../network-throttler.guard';
import {
  adoptLegacySessionCookie,
  completeLegacyAdoption,
  LEGACY_SESSION_COOKIE,
  SESSION_COOKIE,
  SESSION_COOKIE_OPTIONS,
} from '../session-cookie';

describe('CORS: credentials only for an allow-listed origin, never reflected, never null', () => {
  const allowed = new Set(['https://app.example', 'null', '*']);

  it('allows an origin on the list and a request with no Origin header', () => {
    expect(isCorsOriginAllowed('https://app.example', allowed)).toBe(true);
    expect(isCorsOriginAllowed(undefined, allowed)).toBe(true);
  });

  it.each(['https://evil.example', 'https://app.example.evil.example', 'http://app.example', 'https://APP.example'])(
    'refuses %s',
    (origin) => {
      expect(isCorsOriginAllowed(origin, allowed)).toBe(false);
    },
  );

  it('refuses the null origin and a wildcard even if one was put on the list', () => {
    expect(isCorsOriginAllowed('null', allowed)).toBe(false);
    expect(isCorsOriginAllowed('*', allowed)).toBe(false);
  });

  it('allows no wildcard header and does not expose Set-Cookie', () => {
    expect(CORS_OPTIONS.credentials).toBe(true);
    expect(CORS_OPTIONS.allowedHeaders).not.toContain('*');
    expect(CORS_OPTIONS).not.toHaveProperty('exposedHeaders');
  });
});

describe("Auth's session cookie is __Host- prefixed, and the rename signs nobody out", () => {
  const SECRET = 'test-only-session-secret';
  const response = () => {
    const res = { locals: {}, cookie: jest.fn(), clearCookie: jest.fn() };
    return res as typeof res & Response;
  };
  const request = (cookie: string, session?: Record<string, unknown>) =>
    ({ headers: { cookie }, sessionID: 'sid-1', session }) as unknown as Request;

  it('has the attributes the prefix requires', () => {
    expect(SESSION_COOKIE).toBe('__Host-inite.sid');
    expect(SESSION_COOKIE_OPTIONS).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/',
    });
    expect(SESSION_COOKIE_OPTIONS).not.toHaveProperty('domain');
  });

  it('loads a signed-in session held under the old name and re-issues it under the new one', () => {
    const req = request(`theme=dark; ${LEGACY_SESSION_COOKIE}=s%3Aabc.sig`, { userId: 'u1' });
    const res = response();
    const next: NextFunction = jest.fn();
    adoptLegacySessionCookie(req, res, next);
    expect(req.headers.cookie).toContain(`${SESSION_COOKIE}=s%3Aabc.sig`);
    completeLegacyAdoption(SECRET)(req, res, next);
    expect(res.cookie).toHaveBeenCalledWith(
      SESSION_COOKIE,
      's:' + signature.sign('sid-1', SECRET),
      SESSION_COOKIE_OPTIONS,
    );
    expect(res.clearCookie).toHaveBeenCalledWith(LEGACY_SESSION_COOKIE, { path: '/' });
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('never lets an old-named cookie replace the new one', () => {
    const cookie = `${LEGACY_SESSION_COOKIE}=planted; ${SESSION_COOKIE}=real`;
    const req = request(cookie);
    const res = response();
    adoptLegacySessionCookie(req, res, jest.fn());
    expect(req.headers.cookie).toBe(cookie);
    expect(res.locals.legacySessionCookie).toBeUndefined();
  });

  it('drops an old-named session nobody is signed in to instead of carrying it over', () => {
    const regenerate = jest.fn((done: () => void) => done());
    const req = request(`${LEGACY_SESSION_COOKIE}=planted`, { regenerate });
    const res = response();
    const next = jest.fn();
    adoptLegacySessionCookie(req, res, jest.fn());
    completeLegacyAdoption(SECRET)(req, res, next);
    expect(regenerate).toHaveBeenCalled();
    expect(res.cookie).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it('is not confused by the embed cookie, whose name starts the same', () => {
    const req = request('inite.sid.embed=x');
    const res = response();
    adoptLegacySessionCookie(req, res, jest.fn());
    expect(req.headers.cookie).toBe('inite.sid.embed=x');
  });
});

describe('default rate limits count the resolved address, IPv6 per /64', () => {
  it('ignores forwarded headers and groups an IPv6 /64', () => {
    expect(defaultThrottleTracker({ ip: '203.0.113.7', headers: { 'x-forwarded-for': '6.6.6.6' } } as never)).toBe(
      '203.0.113.7',
    );
    expect(defaultThrottleTracker({ ip: '2001:db8:1:2::1' })).toBe(defaultThrottleTracker({ ip: '2001:db8:1:2:9::7' }));
    expect(defaultThrottleTracker({ ip: '2001:db8:1:2::1' })).not.toBe(defaultThrottleTracker({ ip: '2001:db8:1:3::1' }));
    expect(defaultThrottleTracker({ ip: '203.0.113.7' })).not.toBe(defaultThrottleTracker({ ip: '203.0.113.8' }));
  });
});
