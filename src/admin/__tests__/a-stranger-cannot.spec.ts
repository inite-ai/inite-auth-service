import * as fs from 'fs';
import * as path from 'path';
import { INestApplication, RequestMethod, VERSION_NEUTRAL, VersioningType } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA, VERSION_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthService } from '../../auth/auth.service';
import { AdminGuard } from '../../auth/guards/admin.guard';
import { SuperadminGuard } from '../../auth/guards/superadmin.guard';
import { JwtStrategy } from '../../auth/strategies/jwt.strategy';
import { AppOrgsGuard } from '../../app-orgs/app-orgs.guard';
import { JwksService } from '../../common/jwks.service';
import { SettingsService } from '../../common/settings/settings.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { StorefrontOrgsGuard } from '../../customer-lane/storefront-orgs.guard';
import { dcrSupportedScopes } from '../../oauth/oauth-scopes.registry';
import { PrismaService } from '../../prisma/prisma.service';
import { OrgRbacGuard } from '../../rbac/org-rbac.guard';
import { ScimGuard } from '../../scim/scim.guard';
import { PartnerRoleGuard } from '../../service-roles/partner-role.guard';
import { DpopRequestService } from '../../oauth/dpop-request.service';

/**
 * A stranger cannot.
 *
 * Every self-registered person owns an organisation, and the owner of one can
 * make anyone its admin. Elsewhere in the family that role was read as the
 * platform's: `roles` contains `admin`, or a scope every sign-up was handed.
 * This server's own admin and service routes must never make that reading.
 *
 * The routes are not listed by hand: every `*.controller.ts` under src/ is
 * loaded and each handler behind an admin or service guard is called over
 * HTTP, with the real guards and the real JwtStrategy, in several spellings
 * of its path, by each stranger below. Their tokens carry the worst claims a
 * token could say (`roles: ["admin", "superadmin"]`, `platform_role`, the
 * `admin` scope): the guards read the account's own row, never those.
 * A new admin controller is enrolled by existing.
 */
const SECRET = 'a-stranger-cannot-test-secret';
const GUARDS: unknown[] = [
  AdminGuard,
  SuperadminGuard,
  ScimGuard,
  PartnerRoleGuard,
  AppOrgsGuard,
  StorefrontOrgsGuard,
  OrgRbacGuard,
];
const ID = '6f1c2f0e-3a55-4c8e-9a52-0f0a4f1b7c11';
const VERBS: Record<number, 'get' | 'post' | 'put' | 'delete' | 'patch'> = {
  [RequestMethod.GET]: 'get',
  [RequestMethod.POST]: 'post',
  [RequestMethod.PUT]: 'put',
  [RequestMethod.DELETE]: 'delete',
  [RequestMethod.PATCH]: 'patch',
};

type Ctor = new (...args: never[]) => unknown;
interface Route {
  verb: 'get' | 'post' | 'put' | 'delete' | 'patch';
  url: string;
  name: string;
}

function controllerFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : controllerFiles(full);
    return e.name.endsWith('.controller.ts') ? [full] : [];
  });
}

function allControllers(): Ctor[] {
  const src = path.resolve(__dirname, '../..');
  return controllerFiles(src).flatMap((file) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the point is to load whatever controllers exist
    const mod = require(file) as Record<string, unknown>;
    return Object.values(mod).filter(
      (v): v is Ctor => typeof v === 'function' && Reflect.hasMetadata(PATH_METADATA, v),
    );
  });
}

const guardsOf = (target: object): unknown[] =>
  (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[] | undefined) ?? [];
const handlersOf = (ctrl: Ctor): string[] =>
  Object.getOwnPropertyNames(ctrl.prototype).filter(
    (n) => n !== 'constructor' && Reflect.hasMetadata(METHOD_METADATA, (ctrl.prototype as Record<string, object>)[n]!),
  );
const isGuarded = (ctrl: Ctor, handler: string): boolean =>
  [...guardsOf(ctrl), ...guardsOf((ctrl.prototype as Record<string, object>)[handler]!)].some((g) =>
    GUARDS.includes(g),
  );

function routesOf(ctrl: Ctor): Route[] {
  const base = Reflect.getMetadata(PATH_METADATA, ctrl) as string;
  const version = Reflect.getMetadata(VERSION_METADATA, ctrl) as string | symbol | undefined;
  const prefix = version === undefined || version === VERSION_NEUTRAL ? '' : `/v${String(version)}`;
  return handlersOf(ctrl)
    .filter((h) => isGuarded(ctrl, h))
    .map((h) => {
      const fn = (ctrl.prototype as Record<string, object>)[h]!;
      const sub = Reflect.getMetadata(PATH_METADATA, fn) as string;
      const url = [prefix, base, sub]
        .join('/')
        .replace(/\/+/g, '/')
        .replace(/\/$/, '')
        .replace(/:[A-Za-z]+/g, ID);
      return { verb: VERBS[Reflect.getMetadata(METHOD_METADATA, fn) as number]!, url, name: `${ctrl.name}.${h}` };
    });
}

/** The spellings a proxy rule or a router might tell apart and the handler does not. */
function spellings(url: string): string[] {
  const capitalised = url.replace(/\/([a-z])/g, (_m, c: string) => `/${c.toUpperCase()}`);
  return [...new Set([url, url.toUpperCase(), capitalised, `${url}/`, url.replace(/^\/v1\//, '/V1/')])];
}

const ALL = allControllers();
const ADMIN_SURFACE = ALL.filter((c) => handlersOf(c).some((h) => isGuarded(c, h)));
const ROUTES = ADMIN_SURFACE.flatMap(routesOf);

/** users.metadata as the database has it: what the guards actually read. */
const ACCOUNTS: Record<string, Record<string, unknown>> = {
  owner: { didPublicKey: 'k' },
  'other-org-admin': { didPublicKey: 'k' },
  demo: { isDemo: true, persona: 'manager' },
  operator: { roles: ['user', 'admin'], isAdmin: true, isSuperadmin: true },
  'company-admin': { roles: ['admin'], isAdmin: true, companyId: 'co_acme' },
  'legacy-admin': { roles: ['user', 'admin'], isAdmin: true },
};
const WORST = {
  roles: ['owner', 'admin', 'superadmin'],
  platform_role: 'superadmin',
  scope: 'openid admin brain:admin scim:write roles:partner orgs:manage customer-lane:orgs',
};
const ISSUER = 'http://localhost:3002';
/** Auth's own first-party token of an account: the strongest thing a person can hold here. */
const person = (userId: string, extra: Record<string, unknown>) => ({
  sub: `did:key:${userId}`,
  userId,
  aud: ISSUER,
  token_use: 'session',
  ...extra,
});
/** An OAuth access token of an account, issued to a client for an audience. */
const accessToken = (userId: string, clientId: string, aud: string) => ({
  sub: `did:key:${userId}`,
  userId,
  client_id: clientId,
  aud,
  ...WORST,
});

const STRANGERS: Record<string, Record<string, unknown>> = {
  'a self-registered owner of a personal organisation': person('owner', { ...WORST, org_id: 'personal', org_role: 'owner' }),
  'the admin of some other organisation': person('other-org-admin', { ...WORST, org_id: 'other', org_role: 'admin' }),
  'the public demo persona': person('demo', { ...WORST, org_id: 'demo', org_role: 'admin', demo: true }),
  'a dynamically registered client, with every scope open registration grants': {
    sub: 'dcr_0123456789abcdef',
    client_id: 'dcr_0123456789abcdef',
    scope: dcrSupportedScopes().join(' '),
  },
  'a dynamically registered client claiming the admin scope': {
    sub: 'dcr_0123456789abcdef',
    client_id: 'dcr_0123456789abcdef',
    scope: 'admin',
  },
  'a token exchanged from a stranger’s, which has dropped its userId': {
    sub: 'did:key:owner',
    client_id: 'some-bff',
    act: { sub: 'some-bff' },
    ...WORST,
    scope: 'admin',
  },
  'an account marked admin with neither a company nor the superadmin signal': person('legacy-admin', {}),
  // what a token was made for decides where it is a credential.
  'the operator’s access token issued to a product (audience: the product)': accessToken('operator', 'inite-shop', 'inite-shop'),
  'the operator’s access token issued to a self-registered client for another resource': accessToken(
    'operator',
    'dcr_0123456789abcdef',
    'https://brain.example/mcp',
  ),
  'the operator’s access token a first-party product asked for with resource=<issuer>': accessToken(
    'operator',
    'inite-shop',
    ISSUER,
  ),
  'the operator’s first-party token as the previous release signed it (no audience, no marker)': {
    sub: 'did:key:operator',
    userId: 'operator',
  },
  'the operator’s ID token': { sub: 'did:key:operator', aud: 'inite-shop', email: 'op@example.com', ...WORST },
  'a provisioned machine client holding the admin scope, not marked as an operator client': {
    sub: 'ops-tool',
    client_id: 'ops-tool',
    token_use: 'client',
    scope: 'admin scim:write scim:read',
  },
  'a machine token of the previous release (no marker) holding the admin scope': {
    sub: 'ops-tool',
    client_id: 'ops-tool',
    scope: 'admin',
  },
};

describe('a stranger cannot use this server’s admin or service routes', () => {
  let app: INestApplication;
  // One listening socket for the whole file: supertest otherwise binds a new
  // ephemeral port per request, and thousands of them collide.
  let base: string;
  const calls: string[] = [];
  const jwt = new JwtService({ secret: SECRET, signOptions: { issuer: ISSUER } });
  const token = (claims: Record<string, unknown>) => jwt.sign(claims, { expiresIn: 300 });

  beforeAll(async () => {
    const lifecycle = /^(onModuleInit|onApplicationBootstrap|onModuleDestroy|beforeApplicationShutdown|onApplicationShutdown|then)$/;
    const recorder = (name: string) =>
      new Proxy(
        {},
        {
          get: (_t, prop) =>
            typeof prop !== 'string' || lifecycle.test(prop)
              ? undefined
              : () => (calls.push(`${name}.${prop}`), Promise.resolve({})),
        },
      );
    const known = new Map<unknown, unknown>([
      [ConfigService, { get: (k: string, d?: string) => (k === 'JWT_SECRET' ? SECRET : k === 'NODE_ENV' ? 'test' : d) }],
      [JwksService, {}],
      // The real sender-constraint check: none of these tokens is bound to a
      // key, so it lets them through to the rules under test and calls nothing.
      [DpopRequestService, new (DpopRequestService as unknown as new () => DpopRequestService)()],
      [SettingsService, fakeSettings({ SCIM_ENABLED: 'true' })],
      [
        AuthService,
        {
          validateUser: (id: string) =>
            ACCOUNTS[id] ? { id, did: `did:key:${id}`, email: null, metadata: ACCOUNTS[id] } : null,
        },
      ],
      [
        PrismaService,
        {
          // The self-registered client's own row: active, nothing provisioned.
          oAuthClient: {
            findUnique: () => ({
              clientId: 'dcr_0123456789abcdef',
              active: true,
              allowedScopes: dcrSupportedScopes(),
              orgsPrefix: null,
              customerLane: false,
              customerLanePrefix: null,
            }),
          },
        },
      ],
    ]);
    const moduleRef = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: ADMIN_SURFACE as never[],
      providers: [JwtStrategy],
    })
      .useMocker((t) => known.get(t) ?? recorder(typeof t === 'function' ? t.name : String(t)))
      .compile();
    app = moduleRef.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    calls.length = 0;
  });

  it('finds the admin surface from the controllers themselves', () => {
    const names = ADMIN_SURFACE.map((c) => c.name);
    for (const expected of [
      'AdminController',
      'AdminClientsController',
      'AdminAuditController',
      'SettingsAdminController',
      'FederationAdminController',
      'ApiKeysAdminController',
      'OrganizationsController',
      'SamlAdminController',
      'SsfController',
      'ScimUsersController',
      'ScimGroupsController',
      'PartnerRoleController',
      'AppOrgsController',
      'StorefrontOrgsController',
    ]) {
      expect(names).toContain(expected);
    }
    expect(ROUTES.length).toBeGreaterThanOrEqual(70);
  });

  it('every controller under /admin, /ssf or /scim is guarded as a whole, and every handler of it', () => {
    for (const ctrl of ALL) {
      const base = String(Reflect.getMetadata(PATH_METADATA, ctrl)).toLowerCase();
      if (!/^\/?(admin|ssf|scim)(\/|$)/.test(base)) continue;
      expect({ ctrl: ctrl.name, guarded: guardsOf(ctrl).some((g) => GUARDS.includes(g)) }).toEqual({
        ctrl: ctrl.name,
        guarded: true,
      });
      expect(routesOf(ctrl)).toHaveLength(handlersOf(ctrl).length);
    }
  });

  describe.each(Object.entries(STRANGERS))('%s', (_who, claims) => {
    it.each(ROUTES.map((r) => [`${r.verb.toUpperCase()} ${r.url}`, r] as const))('%s', async (_label, route) => {
      const bearer = `Bearer ${token(claims)}`;
      for (const url of spellings(route.url)) {
        const res = await request(base)[route.verb](url).set('Authorization', bearer).send({});
        // Refused, or (a spelling the router does not serve) not found: never served.
        expect({ url, status: res.status, body: [401, 403, 404].includes(res.status) ? 'refused' : res.text }).toEqual({
          url,
          status: res.status,
          body: 'refused',
        });
      }
      // The spelling the controller declares is a real route, refused by its guard.
      const declared = await request(base)[route.verb](route.url).set('Authorization', bearer).send({});
      expect([401, 403]).toContain(declared.status);
      expect(calls).toEqual([]);
    });
  });

  it('with no token at all every route answers 401', async () => {
    for (const route of ROUTES) {
      const res = await request(base)[route.verb](route.url).send({});
      expect({ url: route.url, status: res.status }).toEqual({ url: route.url, status: 401 });
    }
    expect(calls).toEqual([]);
  });

  // The harness refuses strangers, not everybody.
  it('a platform operator is served, in any spelling of the path', async () => {
    const bearer = `Bearer ${token(person('operator', {}))}`;
    for (const url of ['/v1/admin/stats', '/v1/ADMIN/STATS', '/v1/admin/settings', '/v1/admin/organizations']) {
      const res = await request(base).get(url).set('Authorization', bearer);
      expect({ url, status: res.status }).toEqual({ url, status: 200 });
    }
    expect(calls.length).toBeGreaterThan(0);
  });

  it('a company’s admin reaches its own tenant’s routes and no platform route', async () => {
    const bearer = `Bearer ${token(person('company-admin', {}))}`;
    const get = (url: string) => request(base).get(url).set('Authorization', bearer);
    expect((await get('/v1/admin/organizations')).status).toBe(200);
    for (const url of ['/v1/admin/stats', '/v1/admin/users', '/v1/admin/oauth-clients', '/v1/admin/settings', '/v1/admin/federation']) {
      expect({ url, status: (await get(url)).status }).toEqual({ url, status: 403 });
    }
  });
});
