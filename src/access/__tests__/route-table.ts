import * as fs from 'fs';
import * as path from 'path';
import { RequestMethod, VERSION_NEUTRAL } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  VERSION_METADATA,
} from '@nestjs/common/constants';
import { machineScopeOf } from '../../admin/machine-operator';
import { APP_ORGS_SCOPE } from '../../app-orgs/app-orgs';
import { AppOrgsGuard } from '../../app-orgs/app-orgs.guard';
import { AdminGuard } from '../../auth/guards/admin.guard';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { JwtOrSessionGuard } from '../../auth/guards/jwt-or-session.guard';
import { SuperadminGuard } from '../../auth/guards/superadmin.guard';
import { ORGS_SCOPE } from '../../customer-lane/storefront-orgs';
import { StorefrontOrgsGuard } from '../../customer-lane/storefront-orgs.guard';
import { OrgRbacGuard } from '../../rbac/org-rbac.guard';
import { METRICS_SCOPE } from '../../oauth/oauth-scopes.registry';
import { ScimGuard } from '../../scim/scim.guard';
import { MetricsScrapeGuard } from '../../common/metrics-scrape.guard';
import { PARTNER_ROLE_SCOPE } from '../../service-roles/partner-role';
import { PartnerRoleGuard } from '../../service-roles/partner-role.guard';
import { type AccessPolicy, declaredAccess, describeAccess } from '../access.decorator';

/**
 * Every HTTP route of the application, read from the controllers themselves
 * (the way admin/__tests__/a-stranger-cannot.spec.ts finds the admin
 * surface), with two answers for each: what it declares with `@Access`, and
 * what its guards amount to.
 */
export type Ctor = new (...args: never[]) => unknown;

export interface RouteRow {
  /** `GET /v1/admin/stats`: the key of the snapshot and of the baseline. */
  route: string;
  handler: string;
  declared: AccessPolicy | undefined;
  /** What the guards say, or why they say nothing this vocabulary has a word for. */
  guards: AccessPolicy | { kind: 'none' } | { kind: 'unclassified'; why: string };
}

export const SRC = path.resolve(__dirname, '../..');

/** Guards that decide who the caller is. Everything a route's access rests on. */
const MACHINE_DOORS = new Map<unknown, (method: string) => string>([
  // scim.guard.ts: reads need scim:read, changes scim:write.
  [ScimGuard, (method) => (method === 'GET' || method === 'HEAD' ? 'scim:read' : 'scim:write')],
  [PartnerRoleGuard, () => PARTNER_ROLE_SCOPE],
  [AppOrgsGuard, () => APP_ORGS_SCOPE],
  [StorefrontOrgsGuard, () => ORGS_SCOPE],
  [MetricsScrapeGuard, () => METRICS_SCOPE],
]);
const PRINCIPAL_GUARDS: unknown[] = [
  JwtAuthGuard,
  JwtOrSessionGuard,
  AdminGuard,
  SuperadminGuard,
  OrgRbacGuard,
  ...MACHINE_DOORS.keys(),
];
/**
 * Guards that limit or switch a route and authenticate nobody. A guard that
 * is in neither list fails the test: someone has to say which it is.
 */
const NOT_ABOUT_THE_CALLER = new Set([
  // Asks for a solved challenge (Turnstile) when an operator turned it on; identifies nobody.
  'ChallengeGuard',
  'ClientIdThrottlerGuard',
  'DemoGrantThrottlerGuard',
  'IpFloodGuard',
  'LoginEmailThrottlerGuard',
  'LoginSubnetGuard',
  // Asks how recent the sign-in is, after another guard said whose it is.
  'RecentAuthGuard',
  'SamlEnabledGuard',
  'SignInDoorGuard',
  'TokenEndpointThrottlerGuard',
]);
/** token-use.ts keeps its metadata key to itself; the decorators are its public face. */
const ACCESS_TOKEN_RULE = 'inite:accepts-access-token';

export function controllerFiles(dir: string = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : controllerFiles(full);
    return e.name.endsWith('.controller.ts') ? [full] : [];
  });
}

/** Source files that declare a controller: all of them must be `*.controller.ts`. */
export function filesDeclaringAController(dir: string = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : filesDeclaringAController(full);
    if (!e.name.endsWith('.ts') || e.name.endsWith('.d.ts')) return [];
    return /^@Controller\(/m.test(fs.readFileSync(full, 'utf8')) ? [full] : [];
  });
}

export function allControllers(): Ctor[] {
  const seen = new Set<unknown>();
  return controllerFiles().flatMap((file) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the point is to load whatever controllers exist
    const mod = require(file) as Record<string, unknown>;
    return Object.values(mod)
      .filter((v): v is Ctor => typeof v === 'function' && Reflect.hasMetadata(PATH_METADATA, v))
      .filter((ctrl) => !seen.has(ctrl) && seen.add(ctrl));
  });
}

const guardsOf = (target: object): unknown[] =>
  (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[] | undefined) ?? [];

export const handlersOf = (ctrl: Ctor): string[] =>
  Object.getOwnPropertyNames(ctrl.prototype).filter((name) => {
    const fn = (ctrl.prototype as Record<string, unknown>)[name];
    return (
      name !== 'constructor' && typeof fn === 'function' && Reflect.hasMetadata(METHOD_METADATA, fn)
    );
  });

function routeOf(ctrl: Ctor, fn: object): { method: string; url: string } {
  const version = Reflect.getMetadata(VERSION_METADATA, ctrl) as string | symbol | undefined;
  const prefix = version === undefined || version === VERSION_NEUTRAL ? '' : `/v${String(version)}`;
  const url = [
    prefix,
    Reflect.getMetadata(PATH_METADATA, ctrl),
    Reflect.getMetadata(PATH_METADATA, fn),
  ]
    .join('/')
    .replace(/\/+/g, '/')
    .replace(/(.)\/$/, '$1');
  return { method: RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn) as number]!, url };
}

function operatorPolicy(guards: unknown[], fn: object): AccessPolicy {
  const machine = machineScopeOf({ getHandler: () => fn } as never);
  return {
    kind: 'operator',
    scope: guards.includes(SuperadminGuard) ? 'platform' : 'tenant',
    ...(machine ? { machine } : {}),
  };
}

const nameOf = (guard: unknown): string => (guard as { name?: string }).name ?? String(guard);
type TokenRule = 'any-audience' | 'auth-resource' | undefined;

/** A route behind the bearer guard or one of the operator guards built on it. */
function bearerPolicy(principal: unknown[], rule: TokenRule, fn: object): RouteRow['guards'] {
  if (principal.includes(AdminGuard) || principal.includes(SuperadminGuard)) {
    // The audience rules are for a person's self-service routes only.
    if (rule) return { kind: 'unclassified', why: `an operator route that takes ${rule} tokens` };
    return operatorPolicy(principal, fn);
  }
  return { kind: 'person', audience: rule === 'any-audience' ? 'any' : (rule ?? 'auth') };
}

/** A route behind exactly one guard that is not the bearer guard's family. */
function otherPolicy(only: unknown, rule: TokenRule, method: string): RouteRow['guards'] {
  if (only === JwtOrSessionGuard) {
    if (rule) return { kind: 'unclassified', why: `a session route that takes ${rule} tokens` };
    return { kind: 'session' };
  }
  const door = MACHINE_DOORS.get(only);
  if (door) return { kind: 'machine', scope: door(method) };
  // OrgRbacGuard: provided, on no route today, and not in the vocabulary.
  return { kind: 'unclassified', why: `${nameOf(only)} has no word in @Access` };
}

/** What the guards of one handler amount to, in the words of `@Access`. */
export function guardsAmountTo(ctrl: Ctor, handler: string): RouteRow['guards'] {
  const fn = (ctrl.prototype as Record<string, object>)[handler]!;
  const all = [...guardsOf(ctrl), ...guardsOf(fn)];
  const unknown = all.filter(
    (g) => !PRINCIPAL_GUARDS.includes(g) && !NOT_ABOUT_THE_CALLER.has(nameOf(g)),
  );
  if (unknown.length > 0) {
    return {
      kind: 'unclassified',
      why: `guard not known to route-table.ts: ${unknown.map(nameOf).join(', ')}`,
    };
  }
  const principal = [...new Set(all.filter((g) => PRINCIPAL_GUARDS.includes(g)))];
  if (principal.length === 0) return { kind: 'none' };
  const rule = (Reflect.getMetadata(ACCESS_TOKEN_RULE, fn) ??
    Reflect.getMetadata(ACCESS_TOKEN_RULE, ctrl)) as TokenRule;

  // SuperadminGuard is an AdminGuard, and both are a JwtAuthGuard: the
  // strictest one on the route is the one that decides.
  if (principal.every((g) => g === AdminGuard || g === SuperadminGuard || g === JwtAuthGuard)) {
    return bearerPolicy(principal, rule, fn);
  }
  if (principal.length > 1) {
    return {
      kind: 'unclassified',
      why: `more than one kind of caller: ${principal.map(nameOf).join(' + ')}`,
    };
  }
  return otherPolicy(principal[0], rule, routeOf(ctrl, fn).method);
}

export function routeTable(controllers: Ctor[] = allControllers()): RouteRow[] {
  return controllers
    .flatMap((ctrl) =>
      handlersOf(ctrl).map((handler): RouteRow => {
        const { method, url } = routeOf(ctrl, (ctrl.prototype as Record<string, object>)[handler]!);
        return {
          route: `${method} ${url}`,
          handler: `${ctrl.name}.${handler}`,
          declared: declaredAccess(ctrl, handler),
          guards: guardsAmountTo(ctrl, handler),
        };
      }),
    )
    .sort((a, b) => a.route.localeCompare(b.route, 'en'));
}

export function describeGuards(guards: RouteRow['guards']): string {
  if (guards.kind === 'none') return 'none';
  if (guards.kind === 'unclassified') return `unclassified: ${guards.why}`;
  return describeAccess(guards);
}

/**
 * Do the guards amount to the declaration? `public` and `client-auth` both
 * mean no guard authenticates the caller; every other declaration has to be
 * met word for word.
 */
export function agrees(row: RouteRow): boolean {
  if (!row.declared) return false;
  if (row.declared.kind === 'public' || row.declared.kind === 'client-auth') {
    return row.guards.kind === 'none';
  }
  return describeGuards(row.guards) === describeAccess(row.declared);
}
