import type { AccessPolicy } from './access.decorator';
import type { Principal } from './principal';

/**
 * Would the route's declaration admit this caller?
 *
 * The same question the guards answer, asked of the declaration instead:
 * `@Access` says who may call a route, `Principal` says who is calling. The
 * rules below are the guards' rules of today in the declaration's words, so
 * on a route whose guards and declaration agree the answer is always yes;
 * a "no" means the two have drifted apart, or a guard admits a kind of
 * caller the declaration does not name.
 */
export type RefusalReason =
  | 'anonymous'
  | 'not_a_person'
  | 'agent_not_admitted'
  | 'wrong_credential'
  | 'wrong_audience'
  | 'missing_scope'
  | 'not_a_machine'
  | 'not_an_operator'
  | 'operator_reach';

export type Verdict = { allowed: true } | { allowed: false; reason: RefusalReason };

const ALLOW: Verdict = { allowed: true };
const refuse = (reason: RefusalReason): Verdict => ({ allowed: false, reason });

type Person = Extract<Principal, { kind: 'person' }>;
type PersonPolicy = Extract<AccessPolicy, { kind: 'person' }>;
type OperatorPolicy = Extract<AccessPolicy, { kind: 'operator' }>;

/** scim.guard.ts: a client that may write may read. */
function holds(scopes: ReadonlySet<string>, scope: string): boolean {
  return scopes.has(scope) || (scope === 'scim:read' && scopes.has('scim:write'));
}

function notAPerson(principal: Principal): Verdict {
  if (principal.kind === 'anonymous') return refuse('anonymous');
  return refuse(principal.kind === 'agent' ? 'agent_not_admitted' : 'not_a_person');
}

function personToken(policy: PersonPolicy, person: Person): Verdict {
  if (person.credential === 'session-cookie') return refuse('wrong_credential');
  if (person.credential === 'session-token') return ALLOW;
  if (policy.audience === 'any') return ALLOW;
  if (policy.audience === 'auth-resource' && person.authResource) return ALLOW;
  return refuse('wrong_audience');
}

function person(policy: PersonPolicy, principal: Principal): Verdict {
  if (principal.kind === 'agent' && principal.mode === 'delegated') {
    // OIDC userinfo answers whatever access token names a person, an agent's included.
    return policy.audience === 'any' ? ALLOW : refuse('agent_not_admitted');
  }
  if (principal.kind !== 'person') return notAPerson(principal);
  const verdict = personToken(policy, principal);
  if (!verdict.allowed || !policy.scope) return verdict;
  return principal.scopes.has(policy.scope) ? ALLOW : refuse('missing_scope');
}

function operator(policy: OperatorPolicy, principal: Principal): Verdict {
  if (principal.kind === 'anonymous') return refuse('anonymous');
  if (principal.kind === 'agent') return refuse('agent_not_admitted');
  if (principal.kind === 'machine') {
    // A machine operator only where the route names the scope that opens it.
    if (!policy.machine || !principal.operator) return refuse('not_an_operator');
    if (!principal.scopes.has(policy.machine)) return refuse('missing_scope');
  } else {
    if (principal.credential !== 'session-token') return refuse('wrong_credential');
    if (!principal.operator) return refuse('not_an_operator');
  }
  if (policy.scope === 'platform' && principal.operator !== 'platform') {
    return refuse('operator_reach');
  }
  return ALLOW;
}

function session(principal: Principal): Verdict {
  if (principal.kind !== 'person') return notAPerson(principal);
  return principal.credential === 'access-token' ? refuse('wrong_credential') : ALLOW;
}

function machine(scope: string, principal: Principal): Verdict {
  if (principal.kind === 'anonymous') return refuse('anonymous');
  if (principal.kind !== 'machine') return refuse('not_a_machine');
  return holds(principal.scopes, scope) ? ALLOW : refuse('missing_scope');
}

function personOrAgent(scope: string, principal: Principal): Verdict {
  if (principal.kind !== 'person' && principal.kind !== 'agent') return notAPerson(principal);
  return principal.scopes.has(scope) ? ALLOW : refuse('missing_scope');
}

export function evaluate(policy: AccessPolicy, principal: Principal): Verdict {
  switch (policy.kind) {
    case 'public':
    case 'client-auth':
      return ALLOW;
    case 'session':
      return session(principal);
    case 'person':
      return person(policy, principal);
    case 'person-or-agent':
      return personOrAgent(policy.scope, principal);
    case 'machine':
      return machine(policy.scope, principal);
    case 'operator':
      return operator(policy, principal);
  }
}
