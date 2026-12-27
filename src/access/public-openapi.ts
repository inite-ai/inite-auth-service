import type { OpenAPIObject } from '@nestjs/swagger';
import { ACCESS_EXTENSION, type AccessPolicy } from './access.decorator';

/**
 * The OpenAPI document that is served.
 *
 * `SwaggerModule.createDocument` describes every route of the application.
 * What `/openapi.json` and `/docs` hand to a caller nobody has identified is
 * the part an integrator codes against: sign-in, OAuth and OIDC, a person's
 * own account, discovery and health, and the machine doors a product's
 * backend calls. The operator's routes are left out.
 *
 * Which route is which is not decided here. Every handler says who may call
 * it with `@Access` (access.decorator.ts), the declaration travels into the
 * document as `x-inite-access`, and this file only reads it:
 *
 *  - an operation declared `operator` is left out;
 *  - an operation with no declaration is left out too, so a route that
 *    reaches the document without one is not published by default.
 *
 * Whatever only the removed operations used goes with them: a path with no
 * operation left, a tag nothing carries, a schema nothing refers to.
 *
 * The whole document is still what `createDocument` returns; outside
 * production main.ts writes it to `openapi.json` for tooling.
 */
type Kind = AccessPolicy['kind'];

/** The kinds of caller whose routes the served document describes. */
export const PUBLISHED_ACCESS: readonly Kind[] = [
  'public',
  'client-auth',
  'session',
  'person',
  'person-or-agent',
  'machine',
];

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Is this operation one the served document describes? */
export function isPublished(operation: unknown): boolean {
  if (!isObject(operation)) return false;
  return (PUBLISHED_ACCESS as readonly unknown[]).includes(operation[ACCESS_EXTENSION]);
}

/** The path item with its unpublished operations taken out, or nothing if none is left. */
function publishedPathItem(item: Json): Json | undefined {
  const kept = Object.fromEntries(
    Object.entries(item).filter(
      ([key, value]) => !(METHODS as readonly string[]).includes(key) || isPublished(value),
    ),
  );
  return METHODS.some((method) => method in kept) ? kept : undefined;
}

/** Every `#/components/<section>/<name>` the value refers to, into `found`. */
function collectRefs(value: unknown, found: Set<string>): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectRefs(entry, found);
    return;
  }
  if (!isObject(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === '$ref' && typeof entry === 'string') found.add(entry);
    else collectRefs(entry, found);
  }
}

const SCHEMA_REF = '#/components/schemas/';

/** The schemas the paths refer to, and the schemas those refer to in turn. */
function schemasInUse(paths: Json, schemas: Json): Json {
  const refs = new Set<string>();
  collectRefs(paths, refs);
  const kept = new Set<string>();
  const queue = [...refs];
  for (let ref = queue.pop(); ref !== undefined; ref = queue.pop()) {
    if (!ref.startsWith(SCHEMA_REF)) continue;
    const name = ref.slice(SCHEMA_REF.length);
    if (kept.has(name) || !(name in schemas)) continue;
    kept.add(name);
    const inner = new Set<string>();
    collectRefs(schemas[name], inner);
    queue.push(...inner);
  }
  return Object.fromEntries(Object.entries(schemas).filter(([name]) => kept.has(name)));
}

function tagsInUse(paths: Json): Set<string> {
  const used = new Set<string>();
  for (const item of Object.values(paths)) {
    if (!isObject(item)) continue;
    for (const method of METHODS) {
      const operation = item[method];
      if (isObject(operation) && Array.isArray(operation.tags)) {
        for (const tag of operation.tags) used.add(String(tag));
      }
    }
  }
  return used;
}

/** The served document: `full` without the operations of an operator. */
export function publicOpenApiDocument(full: OpenAPIObject): OpenAPIObject {
  const paths: Json = {};
  for (const [url, item] of Object.entries(full.paths as unknown as Json)) {
    const kept = isObject(item) ? publishedPathItem(item) : undefined;
    if (kept) paths[url] = kept;
  }

  const used = tagsInUse(paths);
  const components = full.components
    ? {
        ...full.components,
        ...(full.components.schemas
          ? { schemas: schemasInUse(paths, full.components.schemas as unknown as Json) }
          : {}),
      }
    : undefined;

  return {
    ...full,
    paths,
    ...(full.tags ? { tags: full.tags.filter((tag) => used.has(tag.name)) } : {}),
    ...(components ? { components } : {}),
  } as OpenAPIObject;
}
