import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtStrategy } from '../strategies/jwt.strategy';
import { JwtOrSessionGuard } from '../guards/jwt-or-session.guard';
import type { AuthService } from '../auth.service';
import type { JwksService } from '../../common/jwks.service';
import { carriesDemoClaim, isDemoPersonaUser } from '../demo-boundary';
import { ClientAuthService } from '../../oauth/client-auth.service';
import { OAuthClientInfoController } from '../../oauth/oauth-client-info.controller';
import { OAuthConsentsController } from '../../oauth/oauth-consents.controller';
import { OAuthIntrospectionController } from '../../oauth/oauth-introspection.controller';
import { TokenIntrospectionService } from '../../oauth/token-introspection.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { OAuthRevocationController } from '../../oauth/oauth-revocation.controller';
import { OAuthSessionController } from '../../oauth/oauth-session.controller';
import { OAuthUserinfoController } from '../../oauth/oauth-userinfo.controller';
import { DEMO_ORG_ID, DEMO_PERSONAS } from '../../organizations/demo-tenant';

/** The controllers that share what used to be one: the property holds over all of them. */
const SESSION_SIDE_CONTROLLERS = [
  OAuthSessionController,
  OAuthUserinfoController,
  OAuthRevocationController,
  OAuthIntrospectionController,
  OAuthClientInfoController,
  OAuthConsentsController,
];

/** A request under the Bearer scheme, as the strategy receives it. */
const BEARER = { headers: { authorization: 'Bearer t' } } as never;

/**
 * A demo token (demo-grant.ts) was accepted as an ordinary sign-in by Auth's
 * own endpoints. The property guarded here: neither a token that says `demo`
 * nor the account of a demo persona authenticates at this server, by bearer
 * token or by session, and it does not introspect as active: a product
 * verifies its demo token by signature.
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
    await expect(strategy.validate(BEARER, demoClaims)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('a demo claim on an account that is not a persona: 401', async () => {
    await expect(strategy.validate(BEARER, { ...demoClaims, sub: person.did, userId: person.id })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('an exchanged demo token (no userId, act) is not read as a machine: 401', async () => {
    const exchanged = { sub: persona.did, client_id: 'inite-rent', act: { sub: 'inite-rent' }, scope: 'admin', demo: true };
    await expect(strategy.validate(BEARER, exchanged)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('a token of a persona that does not say demo: 401', async () => {
    const { demo: _demo, ...withoutClaim } = demoClaims;
    await expect(strategy.validate(BEARER, withoutClaim)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('an ordinary person and an ordinary service still pass', async () => {
    await expect(
      strategy.validate(BEARER, {
        sub: person.did,
        userId: person.id,
        aud: 'http://localhost:3002',
        token_use: 'session',
      }),
    ).resolves.toMatchObject({
      kind: 'user',
      userId: person.id,
    });
    await expect(
      strategy.validate(BEARER, { sub: 'svc', aud: 'svc', client_id: 'svc', token_use: 'client', scope: 'scim:read' }),
    ).resolves.toMatchObject({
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

describe('POST /oauth/introspect with a demo token', () => {
  function build(payload: Record<string, unknown>, user: unknown = persona) {
    const verifying = { verifyToken: jest.fn().mockResolvedValue(payload) } as unknown as AuthService;
    const caller = { clientId: 'inite-rent', isPublic: false, redirectUris: [] };
    const clientRegistry = {
      validateClientWithSecret: jest.fn().mockResolvedValue(caller),
      isClientSuspended: jest.fn().mockResolvedValue(false),
    };
    const introspection = new TokenIntrospectionService(
      verifying,
      clientRegistry as never,
      { introspectionClaims: jest.fn().mockResolvedValue(null) } as never,
      { user: { findUnique: jest.fn().mockResolvedValue(user) } } as never,
      fakeSettings({}),
    );
    const controller = new OAuthIntrospectionController(
      new ClientAuthService(clientRegistry as never, {} as never, { get: () => 'https://auth.example' } as never, { isEnabled: () => false, usesMtls: () => false } as never),
      introspection,
    );
    return { controller };
  }

  it('there is no way to turn a token in a URL into a browser session: the route is gone', () => {
    const { controller } = build(demoClaims);
    expect((controller as unknown as Record<string, unknown>).setSession).toBeUndefined();
    for (const ctrl of SESSION_SIDE_CONTROLLERS) {
      expect((ctrl.prototype as unknown as Record<string, unknown>).setSession).toBeUndefined();
    }
  });

  it('a demo token is not active at introspection, for the product it was made for either', async () => {
    const { controller } = build({ ...demoClaims, exp: 2, iat: 1, iss: 'https://auth.example' });
    await expect(controller.introspect('raw.jwt', { client_id: 'inite-rent', client_secret: 'secret' })).resolves.toEqual({
      active: false,
    });
  });

  it('nor is a token of a demo persona that lost its `demo` claim', async () => {
    const { demo: _demo, ...unmarked } = demoClaims;
    const { controller } = build({ ...unmarked, exp: 2, iat: 1, iss: 'https://auth.example' });
    await expect(controller.introspect('raw.jwt', { client_id: 'inite-rent', client_secret: 'secret' })).resolves.toEqual({
      active: false,
    });
  });
});
