import 'reflect-metadata';
import { ApiExtension } from '@nestjs/swagger';

/**
 * Who may call a route, said on the route.
 *
 * Every handler of every controller carries exactly one of the declarations
 * below, on itself or on its controller (the handler's own wins). The
 * declaration is metadata only: it admits and refuses nobody. The guards do
 * that, as before. What it buys is that the two can be compared:
 * `__tests__/access-policy.spec.ts` walks every controller, fails on a
 * handler with no declaration, fails when a handler's guards do not amount
 * to what it declares, and keeps the whole table in
 * `access-policy.snapshot.json`, so a change of who may call a route is a
 * line in the diff of the pull request that makes it.
 *
 * The vocabulary, and the guards each one stands for today:
 *
 *  - `Access.public(reason)`: nobody is authenticated by a guard. Discovery,
 *    health, the start of a sign-in, a route whose proof is a mailed token
 *    or a signature the handler checks. The reason says which.
 *  - `Access.clientAuth(reason)`: the OAuth client is the caller, and the
 *    handler identifies it as its RFC says (`/token`, `/par`, `/revoke`).
 *    No guard.
 *  - `Access.session()`: the browser session, or the first-party token a
 *    sign-in hands the login UI (`JwtOrSessionGuard`).
 *  - `Access.person({ audience })`: a bearer token that is a person's
 *    sign-in here (`JwtAuthGuard`). `audience` says which tokens: `auth`,
 *    only Auth's own first-party token; `auth-resource`, also an access
 *    token a first-party product asked for with this server as its resource
 *    (`@AcceptsAuthResourceToken`); `any`, an access token of any audience
 *    (`@AcceptsAnyAccessToken`, OIDC userinfo). `scope` is a scope the token
 *    must hold; no guard checks one for a person yet.
 *  - `Access.personOrAgent({ scope })`: a route an agent may call for its
 *    person. In the vocabulary so that it has a name; no route uses it and
 *    no guard stands for it.
 *  - `Access.machine(scope)`: a client_credentials token holding `scope`, at
 *    one of the machine doors (`ScimGuard`, `PartnerRoleGuard`, `MetricsScrapeGuard`,
 *    `AppOrgsGuard`, `StorefrontOrgsGuard`).
 *  - `Access.operator(scope, { machine })`: an operator of this server.
 *    `platform` is the platform's own (`SuperadminGuard`); `tenant` also
 *    admits an organisation's admin, kept to its tenant by the handler
 *    (`AdminGuard`). `machine` names the granular scope that opens the route
 *    to a marked machine operator (`@MachineScope`).
 *
 * The same declaration is what the OpenAPI document says about a route: each
 * operation carries its kind as `x-inite-access`, and the document that is
 * served leaves out the operator's routes (`public-openapi.ts`).
 */
export const ACCESS_POLICY = 'inite:access-policy';
/** The OpenAPI extension an operation carries its declared kind in. */
export const ACCESS_EXTENSION = 'x-inite-access';

export type PersonAudience = 'auth' | 'auth-resource' | 'any';
export type OperatorScope = 'platform' | 'tenant';

export type AccessPolicy =
  | { kind: 'public'; reason: string }
  | { kind: 'client-auth'; reason: string }
  | { kind: 'session' }
  | { kind: 'person'; audience: PersonAudience; scope?: string }
  | { kind: 'person-or-agent'; scope: string }
  | { kind: 'machine'; scope: string }
  | { kind: 'operator'; scope: OperatorScope; machine?: string };

type Target = object;

/** One declaration per target: a second one is a mistake, not an override. */
function declare(policy: AccessPolicy): ClassDecorator & MethodDecorator {
  return (target: Target, _key?: string | symbol, descriptor?: PropertyDescriptor): void => {
    const subject = (descriptor ? (descriptor.value as Target) : target) ?? target;
    if (Reflect.hasOwnMetadata(ACCESS_POLICY, subject)) {
      throw new Error('@Access is declared twice on the same route or controller');
    }
    Reflect.defineMetadata(ACCESS_POLICY, policy, subject);
    // On a controller this marks every handler that has no kind of its own,
    // which is the rule of `declaredAccess` below: the handler's own wins.
    if (descriptor) ApiExtension(ACCESS_EXTENSION, policy.kind)(target, _key!, descriptor);
    else ApiExtension(ACCESS_EXTENSION, policy.kind)(target as new () => unknown);
  };
}

function reasoned(kind: 'public' | 'client-auth', reason: string): AccessPolicy {
  if (!reason.trim()) throw new Error(`@Access.${kind} needs a reason`);
  return { kind, reason };
}

export const Access = {
  public: (reason: string) => declare(reasoned('public', reason)),
  clientAuth: (reason: string) => declare(reasoned('client-auth', reason)),
  session: () => declare({ kind: 'session' }),
  person: (opts: { audience?: PersonAudience; scope?: string } = {}) =>
    declare({
      kind: 'person',
      audience: opts.audience ?? 'auth',
      ...(opts.scope ? { scope: opts.scope } : {}),
    }),
  personOrAgent: (opts: { scope: string }) =>
    declare({ kind: 'person-or-agent', scope: opts.scope }),
  machine: (scope: string) => declare({ kind: 'machine', scope }),
  operator: (scope: OperatorScope, opts: { machine?: string } = {}) =>
    declare({ kind: 'operator', scope, ...(opts.machine ? { machine: opts.machine } : {}) }),
};

type Controller = abstract new (...args: never[]) => unknown;

/** The policy a handler declares: its own, else its controller's, else none. */
export function declaredAccess(controller: Controller, handler: string): AccessPolicy | undefined {
  const fn = (controller.prototype as Record<string, unknown>)[handler];
  const own =
    typeof fn === 'function'
      ? (Reflect.getOwnMetadata(ACCESS_POLICY, fn) as AccessPolicy | undefined)
      : undefined;
  return own ?? (Reflect.getOwnMetadata(ACCESS_POLICY, controller) as AccessPolicy | undefined);
}

/** One line per policy, for the snapshot and for a failure message. */
export function describeAccess(policy: AccessPolicy): string {
  switch (policy.kind) {
    case 'public':
    case 'client-auth':
      return policy.kind;
    case 'session':
      return 'session';
    case 'person':
      return `person audience=${policy.audience}${policy.scope ? ` scope=${policy.scope}` : ''}`;
    case 'person-or-agent':
      return `person-or-agent scope=${policy.scope}`;
    case 'machine':
      return `machine scope=${policy.scope}`;
    case 'operator':
      return `operator ${policy.scope}${policy.machine ? ` machine=${policy.machine}` : ''}`;
  }
}
