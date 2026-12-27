import { baseUrl } from './support/env';

/**
 * What the booted application serves as its OpenAPI document, to a caller
 * with no credentials: the public document (src/access/public-openapi.ts).
 * The unit test compares the document with the route table; this one reads
 * what main.ts actually mounted, at every address it is mounted on.
 */
type Operation = { tags?: string[]; 'x-inite-access'?: string };
type Document = { paths: Record<string, Record<string, Operation>>; tags?: { name: string }[] };

const METHODS = ['get', 'put', 'post', 'delete', 'patch'];
const get = (path: string) => fetch(new URL(path, baseUrl()));

function operations(document: Document): Array<[string, Operation]> {
  return Object.entries(document.paths).flatMap(([url, item]) =>
    METHODS.filter((method) => item[method]).map((method): [string, Operation] => [
      `${method} ${url}`,
      item[method]!,
    ]),
  );
}

describe('the OpenAPI document the application serves', () => {
  let document: Document;

  beforeAll(async () => {
    const res = await get('/openapi.json');
    expect(res.status).toBe(200);
    document = (await res.json()) as Document;
  });

  it('describes what an integration codes against', () => {
    const keys = operations(document).map(([key]) => key);
    for (const key of [
      'get /health',
      'get /.well-known/openid-configuration',
      'get /.well-known/jwks.json',
      'get /v1/oauth/authorize',
      'post /v1/oauth/token',
      'post /v1/oauth/register',
      'get /v1/oauth/userinfo',
      'get /scim/v2/Users',
    ]) {
      expect(keys).toContain(key);
    }
  });

  it('has no operation of an operator and no path under an admin prefix', () => {
    const all = operations(document);
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter(([, op]) => op['x-inite-access'] === 'operator')).toEqual([]);
    expect(all.filter(([, op]) => op['x-inite-access'] === undefined)).toEqual([]);
    expect(all.filter(([, op]) => (op.tags ?? []).includes('admin'))).toEqual([]);
    expect(Object.keys(document.paths).filter((url) => url.split('/').includes('admin'))).toEqual(
      [],
    );
    expect((document.tags ?? []).map((tag) => tag.name)).not.toContain('admin');
  });

  it('is the same document as YAML and behind the Swagger UI', async () => {
    const yaml = await get('/docs-yaml');
    expect(yaml.status).toBe(200);
    const text = await yaml.text();
    expect(text).toContain('/v1/oauth/token');
    expect(text).not.toMatch(/\/v1\/admin\b/);

    const init = await get('/docs/swagger-ui-init.js');
    expect(init.status).toBe(200);
    const script = await init.text();
    expect(script).toContain('/v1/oauth/token');
    expect(script).not.toMatch(/\/v1\/admin\b/);
  });
});
