import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RequestMethod, VERSION_NEUTRAL } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  VERSION_METADATA,
} from '@nestjs/common/constants';
import { JwtAuthGuard } from '../../../src/auth/guards/jwt-auth.guard';
import { JwtOrSessionGuard } from '../../../src/auth/guards/jwt-or-session.guard';

/**
 * The routes that act for the person who is signed in, read from the
 * controllers themselves and not from a list kept by hand: every handler
 * whose guard is the person guard (a bearer token that is a sign-in here) or
 * the session guard (the browser session or that token). A route added
 * behind either is enrolled by existing.
 *
 * The admin and machine doors have guards of their own (subclasses) and
 * their own cases; they are not in this list.
 */
export interface PersonRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  handler: string;
}

type Ctor = new (...args: never[]) => unknown;
const PERSON_GUARDS: unknown[] = [JwtAuthGuard, JwtOrSessionGuard];
/** Stands in for any path parameter: the guard answers before a handler looks at it. */
const ID = '6f1c2f0e-3a55-4c8e-9a52-0f0a4f1b7c11';

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : controllerFiles(full);
    return entry.name.endsWith('.controller.ts') ? [full] : [];
  });
}

const guardsOf = (target: object): unknown[] =>
  (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[] | undefined) ?? [];

function routesOf(ctrl: Ctor): PersonRoute[] {
  const base = Reflect.getMetadata(PATH_METADATA, ctrl) as string;
  const version = Reflect.getMetadata(VERSION_METADATA, ctrl) as string | symbol | undefined;
  const prefix = version === undefined || version === VERSION_NEUTRAL ? '' : `/v${String(version)}`;
  const proto = ctrl.prototype as Record<string, object>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && Reflect.hasMetadata(METHOD_METADATA, proto[name]!))
    .filter((name) =>
      [...guardsOf(ctrl), ...guardsOf(proto[name]!)].some((g) => PERSON_GUARDS.includes(g)),
    )
    .map((name) => {
      const fn = proto[name]!;
      const path = [prefix, base, Reflect.getMetadata(PATH_METADATA, fn) as string]
        .join('/')
        .replace(/\/+/g, '/')
        .replace(/(.)\/$/, '$1')
        .replace(/:[A-Za-z]+/g, ID);
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn) as number];
      return { method: method as PersonRoute['method'], path, handler: `${ctrl.name}.${name}` };
    });
}

export function personRoutes(): PersonRoute[] {
  const seen = new Set<unknown>();
  return controllerFiles(resolve(__dirname, '../../../src')).flatMap((file) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the point is to load whatever controllers exist
    const mod = require(file) as Record<string, unknown>;
    return Object.values(mod)
      .filter((v): v is Ctor => typeof v === 'function' && Reflect.hasMetadata(PATH_METADATA, v))
      .filter((ctrl) => !seen.has(ctrl) && seen.add(ctrl))
      .flatMap(routesOf);
  });
}
