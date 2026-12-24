import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { JwtStrategy } from '../strategies/jwt.strategy';
import { JwtOrSessionGuard } from '../guards/jwt-or-session.guard';
import type { AuthService } from '../auth.service';
import type { JwksService } from '../../common/jwks.service';
import { carriesDemoClaim, isDemoPersonaUser, refuseDemoSession } from '../demo-boundary';
import { OAuthSessionController } from '../../oauth/oauth-session.controller';
import { DEMO_ORG_ID, DEMO_PERSONAS } from '../../organizations/demo-tenant';

/**
 * A demo token (demo-grant.ts) was accepted as an ordinary sign-in by Auth's
 * own endpoints. The property guarded here: neither a token that says `demo`
 * nor the account of a demo persona authenticates at this server, by bearer
 * token or by session; a product can still introspect the token.
 */

const persona = {
  id: 'u-demo',
  did: 'did:inite:manager',
  email: 'bruno@demo.invalid',
  metadata: { isDemo: true, persona: 'manager' },
};
const person = { id: 'u-1', did: 'did:key:person', email: 'a@example.com', metadata: { roles: ['user'] } };
const users: Record<string, unknown> = { [persona.id]: persona, [person.id]: person };

const authService = {
  validateUser: jest.fn(async (id: string) => {
    if (!users[id]) throw new Error('Identity not found');
    return users[id];
  }),
} as unknown as AuthService;

/** The claims the demo grant signs (demo-grant.service.ts). */
const demoClaims = {
  sub: persona.did,
  userId: persona.id,
  client_id: 'inite-rent',
  aud: 'inite-rent',
  scope: 'openid profile rent:read',
  roles: ['user'],
  org_id: DEMO_ORG_ID,
  org_role: 'admin',
  demo: true,
};

describe('the demo markers', () => {
  it('any demo claim but an explicit false counts', () => {
    expect(carriesDemoClaim({ demo: true })).toBe(true);
    expect(carriesDemoClaim({ demo: 'true' })).toBe(true);
    expect(carriesDemoClaim({ demo: 1 })).toBe(true);
    expect(carriesDemoClaim({ demo: null })).toBe(true);
    expect(carriesDemoClaim({ demo: false })).toBe(false);
    expect(carriesDemoClaim({})).toBe(false);
    expect(carriesDemoClaim(null)).toBe(false);
  });

  it('a persona is known by its marker or by its seeded address', () => {
    expect(isDemoPersonaUser({ email: 'x@example.com', metadata: { isDemo: true } })).toBe(true);
    for (const p of DEMO_PERSONAS) expect(isDemoPersonaUser({ email: p.email, metadata: null })).toBe(true);
    expect(isDemoPersonaUser(person)).toBe(false);
    expect(isDemoPersonaUser({ email: null, metadata: { isDemo: 'yes' } })).toBe(false);
    expect(isDemoPersonaUser(null)).toBe(false);
  });
});

describe('JwtStrategy refuses a demo token on every bearer-guarded endpoint', () => {
  const config = {
    get: (k: string, d?: string) => (k === 'JWT_SECRET' ? 'test-secret' : k === 'NODE_ENV' ? 'test' : d),
  } as unknown as ConfigService;
  const strategy = new JwtStrategy(authService, config, {} as JwksService);

  it('a demo token of a persona: 401', async () => {
    await expect(strategy.validate(demoClaims)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('a demo claim on an account that is not a persona: 401', async () => {
    await expect(strategy.validate({ ...demoClaims, sub: person.did, userId: person.id })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('an exchanged demo token (no userId, act) is not read as a machine: 401', async () => {
    const exchanged = { sub: persona.did, client_id: 'inite-rent', act: { sub: 'inite-rent' }, scope: 'admin', demo: true };
    await expect(strategy.validate(exchanged)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('a token of a persona that does not say demo: 401', async () => {
    const { demo: _demo, ...withoutClaim } = demoClaims;
    await expect(strategy.validate(withoutClaim)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('an ordinary person and an ordinary service still pass', async () => {
    await expect(strategy.validate({ sub: person.did, userId: person.id, scope: 'openid' })).resolves.toMatchObject({
      kind: 'user',
      userId: person.id,
    });
    await expect(strategy.validate({ sub: 'svc', aud: 'svc', scope: 'admin' })).resolves.toMatchObject({
      kind: 'machine',
      delegated: false,
    });
  });
});

describe('JwtOrSessionGuard refuses a session of a demo persona', () => {
  const guard = new JwtOrSessionGuard(authService);
  const ctx = (session: unknown) => {
    const req = { session, headers: {} } as { session: unknown; headers: object; user?: unknown };
    return {
      req,
      context: { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext,
    };
  };

  it('persona session: 401, and no principal is set', async () => {
    const { req, context } = ctx({ userId: persona.id });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(req.user).toBeUndefined();
  });

  it('a session naming nobody: 401', async () => {
    await expect(guard.canActivate(ctx({ userId: 'gone' }).context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('an ordinary session still passes', async () => {
    const { req, context } = ctx({ userId: person.id });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.user).toEqual({ userId: person.id });
  });
});

describe('GET /oauth/session and POST /oauth/introspect with a demo token', () => {
  const prisma = {
    user: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null) },
  };

  function build(payload: Record<string, unknown>) {
    const verifying = { verifyToken: jest.fn().mockResolvedValue(payload) } as unknown as AuthService;
    const oauthService = {
      refuseDemoSession: (p: Record<string, unknown>) => refuseDemoSession(prisma as never, p),
    };
    const clientRegistry = { validateClientWithSecret: jest.fn().mockResolvedValue({ clientId: 'inite-rent' }) };
    const origins = { isAllowedOrigin: jest.fn().mockResolvedValue(true) };
    const controller = new OAuthSessionController(
      oauthService as never,
      clientRegistry as never,
      {} as never,
      origins as never,
      verifying,
      {} as never,
      {} as never,
      { introspectionClaims: jest.fn().mockResolvedValue(null) } as never,
      {} as never,
      {} as never,
    );
    const session: { id: string; userId?: string } = { id: 's1' };
    const res = { json: jest.fn((b: unknown) => b), redirect: jest.fn() } as unknown as Response;
    const setSession = () =>
      controller.setSession('raw.jwt', 'https://app.example.com/', { session } as unknown as Request, res);
    return { controller, session, res, setSession };
  }

  it('a demo token makes no browser session: 401', async () => {
    const { session, res, setSession } = build(demoClaims);
    await expect(setSession()).rejects.toBeInstanceOf(UnauthorizedException);
    expect(session.userId).toBeUndefined();
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('nor does a token of a persona that does not say demo', async () => {
    const { demo: _demo, ...withoutClaim } = demoClaims;
    const { session, setSession } = build(withoutClaim);
    await expect(setSession()).rejects.toBeInstanceOf(UnauthorizedException);
    expect(session.userId).toBeUndefined();
  });

  it('an ordinary token still does', async () => {
    const { session, res, setSession } = build({ sub: person.did, userId: person.id });
    await setSession();
    expect(session.userId).toBe(person.id);
    expect(res.redirect).toHaveBeenCalledWith('https://app.example.com/');
  });

  it('kept: a product authenticated as a client can still introspect a demo token', async () => {
    const { controller } = build({ ...demoClaims, exp: 2, iat: 1, iss: 'https://auth.example' });
    await expect(controller.introspect('raw.jwt', 'inite-rent', 'secret')).resolves.toMatchObject({
      active: true,
      sub: persona.did,
      client_id: 'inite-rent',
      org_role: 'admin',
    });
  });
});
