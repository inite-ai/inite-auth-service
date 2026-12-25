import type { Request } from 'express';
import { resolveAdminScope } from '../admin/admin-scope';
import type {
  AuthenticatedUser,
  MachinePrincipal,
  UserPrincipal,
} from '../auth/authenticated-user';
import { lastAuthenticatedAt } from './auth-age';

/**
 * Who is calling, as one typed value.
 *
 * The guards decide whether a request is admitted, as before, and leave what
 * they found on `req.user` in one of three shapes (a person's token, a
 * machine's token, or `{ userId }` for the browser session). This file reads
 * those shapes in ONE place and gives every other reader the same answer:
 *
 *  - `person`: a human account, by its browser session, by this server's own
 *    first-party token, or by an access token issued to a client.
 *  - `agent`: software acting for a person (`delegated`: the person is the
 *    token's subject and the token names an actor, RFC 8693 `act`), or for
 *    itself (`autonomous`: a self-registered client whose subject is its own
 *    agent identifier).
 *  - `machine`: a client_credentials token of a service.
 *  - `anonymous`: no guard authenticated anybody.
 *
 * It decides nothing. `resolvePrincipal` is a pure function of the request;
 * the guards call {@link attachPrincipal} after they admit, so `req.principal`
 * is set beside `req.user` on every guarded route.
 */
export type PersonCredential = 'session-cookie' | 'session-token' | 'access-token';
export type OperatorReach = 'platform' | 'tenant';

export interface AnonymousPrincipal {
  kind: 'anonymous';
}

export interface PersonPrincipal {
  kind: 'person';
  userId: string;
  credential: PersonCredential;
  /** The client an access token was issued to; null for the session and the first-party token. */
  clientId: string | null;
  /** An access token a first-party product asked for with this server as its resource. */
  authResource: boolean;
  scopes: ReadonlySet<string>;
  /** When the person last proved who they are, as far as this request shows. */
  authAt: Date | null;
  /** The passkey ceremony a first-party token states. */
  passkeyAt: Date | null;
  /** What the account's own row lets it operate, read on this request; null for an ordinary account. */
  operator: OperatorReach | null;
}

export interface AgentPrincipal {
  kind: 'agent';
  mode: 'delegated' | 'autonomous';
  /** The agent's identifier when the token names one. */
  agentId: string | null;
  clientId: string | null;
  /** The person a delegated agent acts for. */
  onBehalfOf: string | null;
  scopes: ReadonlySet<string>;
}

export interface MachineCallerPrincipal {
  kind: 'machine';
  clientId: string | null;
  clientClass: 'provisioned' | 'self-registered';
  /** The token came out of a token exchange. */
  delegated: boolean;
  audience: string | string[] | null;
  scopes: ReadonlySet<string>;
  /** Set once an operator guard read the client row and found a marked machine operator. */
  operator: OperatorReach | null;
}

export type Principal =
  AnonymousPrincipal | PersonPrincipal | AgentPrincipal | MachineCallerPrincipal;

export const ANONYMOUS: AnonymousPrincipal = Object.freeze({ kind: 'anonymous' });

type RequestLike = { user?: unknown; session?: unknown; principal?: Principal };
type SessionUser = { kind?: undefined; userId?: unknown };

const AGENT_SUBJECT = /^did:web:[^\s]+:agents:[^\s:]+$/;
const scopesOf = (scope: unknown): ReadonlySet<string> =>
  scope instanceof Set ? (scope as Set<string>) : new Set<string>();

function operatorReach(user: AuthenticatedUser): OperatorReach | null {
  const scope = resolveAdminScope(user);
  if (!scope) return null;
  return scope.kind === 'superadmin' ? 'platform' : 'tenant';
}

function fromPersonToken(req: RequestLike, user: UserPrincipal): PersonPrincipal | AgentPrincipal {
  if (user.actor) {
    return {
      kind: 'agent',
      mode: 'delegated',
      agentId: user.actor.sub,
      clientId: user.actor.clientId ?? user.clientId ?? null,
      onBehalfOf: user.userId,
      scopes: scopesOf(user.scope),
    };
  }
  return {
    kind: 'person',
    userId: user.userId,
    credential: user.tokenUse === 'session' ? 'session-token' : 'access-token',
    clientId: user.clientId ?? null,
    authResource: user.authResource === true,
    scopes: scopesOf(user.scope),
    authAt: lastAuthenticatedAt(req as Request),
    passkeyAt: user.passkeyAt instanceof Date ? user.passkeyAt : null,
    operator: operatorReach(user),
  };
}

function fromMachineToken(user: MachinePrincipal): MachineCallerPrincipal | AgentPrincipal {
  // A self-registered client acting for itself: its subject is its own agent identifier.
  if (user.dynamicClient === true && !user.delegated && AGENT_SUBJECT.test(user.sub ?? '')) {
    return {
      kind: 'agent',
      mode: 'autonomous',
      agentId: user.sub,
      clientId: user.clientId,
      onBehalfOf: null,
      scopes: scopesOf(user.scope),
    };
  }
  return {
    kind: 'machine',
    clientId: user.clientId,
    clientClass: user.dynamicClient === true ? 'self-registered' : 'provisioned',
    delegated: user.delegated === true,
    audience: user.audience,
    scopes: scopesOf(user.scope),
    operator: user.operatorClient ? operatorReach(user) : null,
  };
}

/** The browser session a guard admitted: `{ userId }`, with no token behind it. */
function fromSession(req: RequestLike, userId: string): PersonPrincipal {
  return {
    kind: 'person',
    userId,
    credential: 'session-cookie',
    clientId: null,
    authResource: false,
    scopes: new Set<string>(),
    authAt: lastAuthenticatedAt(req as Request),
    passkeyAt: null,
    operator: null,
  };
}

/**
 * The caller of this request, from what its guards left on it. A request no
 * guard authenticated is anonymous, whatever cookie it carries: a session is
 * a principal only once a guard has checked the account behind it.
 */
export function resolvePrincipal(req: RequestLike): Principal {
  const user = req.user as AuthenticatedUser | SessionUser | undefined;
  if (!user || typeof user !== 'object') return ANONYMOUS;
  if (user.kind === 'machine') return fromMachineToken(user);
  if (typeof user.userId !== 'string' || user.userId.length === 0) return ANONYMOUS;
  if (user.kind === 'user') return fromPersonToken(req, user);
  return user.kind === undefined ? fromSession(req, user.userId) : ANONYMOUS;
}

/** Resolves the caller and leaves it on `req.principal`. Called by a guard once it has admitted. */
export function attachPrincipal(req: RequestLike): Principal {
  const principal = resolvePrincipal(req);
  req.principal = principal;
  return principal;
}

/** One word for a metric label or a log line; never an identifier. */
export function principalLabel(principal: Principal): string {
  switch (principal.kind) {
    case 'person':
      return `person:${principal.credential}`;
    case 'agent':
      return `agent:${principal.mode}`;
    case 'machine':
      return `machine:${principal.clientClass}${principal.delegated ? ':delegated' : ''}`;
    default:
      return 'anonymous';
  }
}
