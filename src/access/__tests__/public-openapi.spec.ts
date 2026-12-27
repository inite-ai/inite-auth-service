import { type INestApplication, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { ACCESS_EXTENSION } from '../access.decorator';
import { isPublished, publicOpenApiDocument, PUBLISHED_ACCESS } from '../public-openapi';
import { allControllers, describeGuards, type RouteRow, routeTable } from './route-table';

/**
 * The served OpenAPI document describes the routes an integrator codes
 * against and none of the operator's.
 *
 * The document is built here the way main.ts builds it, from every
 * controller of the application, with every provider replaced by a stand-in
 * (only the routes and their decorators matter). It is then compared with
 * the route table of access-policy.spec.ts, which reads the same controllers
 * a second way:
 *
 *  - a route declared `operator`, or behind an operator's guard, is in the
 *    whole document and not in the served one: a new admin route that
 *    reaches the served document fails here;
 *  - every other route is in the served document, so a route does not leave
 *    it by accident either;
 *  - the operations an integration starts with are listed by name.
 */
type Json = Record<string, unknown>;
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'];

/** A provider nobody calls: any property is itself, any call returns itself. */
function standIn(): unknown {
  const self: unknown = new Proxy(function () {}, {
    get: (_target, key) => (key === 'then' ? undefined : self),
    apply: () => self,
    construct: () => self as object,
  });
  return self;
}

/** `GET /v1/admin/users/:id` as the document writes it: `get /v1/admin/users/{id}`. */
const documentKey = (route: string): string => {
  const [method, url] = route.split(' ') as [string, string];
  return `${method.toLowerCase()} ${url.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`;
};

function operationsOf(document: OpenAPIObject): Map<string, Json> {
  const out = new Map<string, Json>();
  for (const [url, item] of Object.entries(document.paths as unknown as Record<string, Json>)) {
    for (const method of METHODS) {
      if (item[method]) out.set(`${method} ${url}`, item[method] as Json);
    }
  }
  return out;
}

const isOperator = (row: RouteRow): boolean =>
  row.declared?.kind === 'operator' || row.guards.kind === 'operator';

/** Routes that are in no document at all (`@ApiExcludeEndpoint`), and why. */
const IN_NO_DOCUMENT = new Map([
  ['get /metrics', 'the Prometheus scrape is not an API and is not served through the proxy'],
]);

/** What an integration starts with. Removing one of these breaks somebody's client. */
const AN_INTEGRATION_NEEDS = [
  'get /health',
  'get /.well-known/openid-configuration',
  'get /.well-known/oauth-authorization-server',
  'get /.well-known/oauth-protected-resource',
  'get /.well-known/jwks.json',
  'get /.well-known/ssf-configuration',
  'get /v1/oauth/authorize',
  'post /v1/oauth/token',
  'post /v1/oauth/par',
  'post /v1/oauth/register',
  'post /v1/oauth/revoke',
  'post /v1/oauth/introspect',
  'post /v1/oauth/device_authorization',
  'get /v1/oauth/userinfo',
  'get /v1/oauth/logout',
  'post /v1/auth/otp/request',
  'post /v1/auth/otp/verify',
  'get /scim/v2/ServiceProviderConfig',
  'get /scim/v2/Users',
  'post /scim/v2/Users',
  'get /scim/v2/Groups',
];

describe('the served OpenAPI document', () => {
  let app: INestApplication;
  let full: OpenAPIObject;
  let served: OpenAPIObject;
  let fullOps: Map<string, Json>;
  let servedOps: Map<string, Json>;
  const table = routeTable();

  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: allControllers() })
      .useMocker(() => standIn())
      .compile();
    app = module.createNestApplication({ logger: false });
    app.enableVersioning({ type: VersioningType.URI });
    await app.init();
    full = SwaggerModule.createDocument(app, new DocumentBuilder().addTag('admin').build());
    served = publicOpenApiDocument(full);
    fullOps = operationsOf(full);
    servedOps = operationsOf(served);
  });

  afterAll(async () => {
    await app.close();
  });

  it('is compared with a route table that has operator routes and other routes in it', () => {
    expect(table.filter(isOperator).length).toBeGreaterThan(40);
    expect(table.filter((row) => !isOperator(row)).length).toBeGreaterThan(100);
  });

  it('has no route of an operator, and the whole document has every one of them', () => {
    const operator = table.filter(isOperator).map((row) => documentKey(row.route));
    // The whole document knows the route under this key: the check below is not vacuous.
    expect(operator.filter((key) => !fullOps.has(key))).toEqual([]);
    expect(operator.filter((key) => servedOps.has(key))).toEqual([]);
  });

  it('has no route behind an operator guard, whatever the route declares', () => {
    const guarded = table.filter((row) => row.guards.kind === 'operator');
    const published = guarded
      .filter((row) => servedOps.has(documentKey(row.route)))
      .map((row) => `${row.route} (${describeGuards(row.guards)})`);
    expect(published).toEqual([]);
  });

  it('has every other route of the application, except the ones in no document', () => {
    const expected = table
      .filter((row) => !isOperator(row))
      .map((row) => documentKey(row.route))
      .filter((key) => !IN_NO_DOCUMENT.has(key))
      .sort();
    expect([...servedOps.keys()].sort()).toEqual(expected);
    for (const key of IN_NO_DOCUMENT.keys()) expect(fullOps.has(key)).toBe(false);
  });

  it.each(AN_INTEGRATION_NEEDS)('still has %s', (key) => {
    expect(servedOps.has(key)).toBe(true);
  });

  it('says of every operation who may call it', () => {
    for (const [key, operation] of servedOps) {
      expect([key, operation[ACCESS_EXTENSION]]).toEqual([
        key,
        expect.stringMatching(new RegExp(`^(${PUBLISHED_ACCESS.join('|')})$`)),
      ]);
    }
  });

  it('has no path under an admin prefix and no admin tag', () => {
    const paths = Object.keys(served.paths);
    expect(paths.filter((url) => url.split('/').includes('admin'))).toEqual([]);
    expect((served.tags ?? []).map((tag) => tag.name)).not.toContain('admin');
    expect((full.tags ?? []).map((tag) => tag.name)).toContain('admin');
    for (const operation of servedOps.values()) {
      expect(operation.tags ?? []).not.toContain('admin');
    }
  });

  it('keeps only the schemas it refers to, and refers to none it dropped', () => {
    const schemas = (served.components?.schemas ?? {}) as Json;
    const text = JSON.stringify({ paths: served.paths, schemas });
    const referred = new Set(
      [...text.matchAll(/"#\/components\/schemas\/([^"]+)"/g)].map((match) => match[1]!),
    );
    expect([...referred].filter((name) => !(name in schemas))).toEqual([]);
    expect(Object.keys(schemas).filter((name) => !referred.has(name))).toEqual([]);
  });
});

describe('publicOpenApiDocument', () => {
  const document = (paths: Json, extra: Json = {}): OpenAPIObject =>
    ({ openapi: '3.0.0', info: { title: 't', version: '1' }, paths, ...extra }) as OpenAPIObject;
  const op = (access?: string, more: Json = {}): Json => ({
    responses: {},
    ...(access ? { [ACCESS_EXTENSION]: access } : {}),
    ...more,
  });

  it('leaves out an operation that declares nothing', () => {
    expect(isPublished(op())).toBe(false);
    expect(isPublished(op('operator'))).toBe(false);
    expect(isPublished(op('something-new'))).toBe(false);
    const out = publicOpenApiDocument(document({ '/a': { get: op(), post: op('public') } }));
    expect(out.paths).toEqual({ '/a': { post: op('public') } });
  });

  it('drops a path with no operation left and keeps one that has any', () => {
    const out = publicOpenApiDocument(
      document({
        '/v1/admin/x': { get: op('operator'), parameters: [] },
        '/v1/mixed': { get: op('person'), delete: op('operator') },
      }),
    );
    expect(Object.keys(out.paths)).toEqual(['/v1/mixed']);
    expect(Object.keys(out.paths['/v1/mixed']!)).toEqual(['get']);
  });

  it('drops the tags and schemas only the removed operations used', () => {
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    const out = publicOpenApiDocument(
      document(
        {
          '/v1/admin/x': { get: op('operator', { tags: ['admin'], requestBody: ref('AdminDto') }) },
          '/v1/y': { get: op('public', { tags: ['auth'], requestBody: ref('Outer') }) },
        },
        {
          tags: [{ name: 'admin' }, { name: 'auth' }],
          components: {
            securitySchemes: { bearer: { type: 'http' } },
            schemas: { AdminDto: {}, Outer: { properties: { inner: ref('Inner') } }, Inner: {} },
          },
        },
      ),
    );
    expect(out.tags).toEqual([{ name: 'auth' }]);
    expect(Object.keys(out.components!.schemas!).sort()).toEqual(['Inner', 'Outer']);
    expect(out.components!.securitySchemes).toEqual({ bearer: { type: 'http' } });
  });

  it('does not change the document it was given', () => {
    const full = document({
      '/v1/admin/x': { get: op('operator') },
      '/v1/y': { get: op('public') },
    });
    const before = JSON.stringify(full);
    publicOpenApiDocument(full);
    expect(JSON.stringify(full)).toBe(before);
  });
});
