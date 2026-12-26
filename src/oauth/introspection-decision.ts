import { carriesDemoClaim } from '../auth/demo-boundary';
import { audienceIncludes, CLIENT_TOKEN_USE, SESSION_TOKEN_USE } from '../auth/token-use';
import type { TokenKind } from '../tokens/token-kinds';
import { EXCHANGE_TOKEN_USE } from './exchange-subject';
import { isSelfRegisteredClientId } from './oauth-scopes.registry';
import { isOwnResource, type ResourceBoundClient } from './resource-registry';

type Claims = Record<string, unknown>;

/** What a token presented for introspection turned out to be. */
export type IntrospectedKind = TokenKind | 'api_key' | 'unknown';

const BACKCHANNEL_LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

/**
 * The kind of a token this server signed, read from its positive marks
 * (auth/token-use.ts, tokens/*). The signature says only that this server
 * made it; a kind is never concluded from a field that is missing alone:
 *
 *  - `events`: a logout token or a security event token;
 *  - `token_use`: `session`, `client` or `exchange`, each with the shape its
 *    builder writes (a client token names its client and no actor);
 *  - no `token_use`, a `userId` and a `client_id`: a person's access token,
 *    or the demo token when it says `demo`;
 *  - no `token_use`, no `userId`, no `client_id`: an ID token.
 *
 * Anything else is `unknown`.
 */
export function introspectedKind(payload: Claims): IntrospectedKind {
  if (payload.events !== undefined) return eventKind(payload.events);
  const hasClient = typeof payload.client_id === 'string' && payload.client_id !== '';
  if (payload.token_use !== undefined) return markedKind(payload, hasClient);
  if (typeof payload.userId !== 'string') return hasClient ? 'unknown' : 'id';
  // The session token as it was before it was marked: a person, and nothing else.
  if (!hasClient) return payload.aud === undefined ? 'session' : 'unknown';
  return carriesDemoClaim(payload) ? 'demo' : 'access';
}

function eventKind(events: unknown): IntrospectedKind {
  const logout = !!events && typeof events === 'object' && BACKCHANNEL_LOGOUT_EVENT in events;
  return logout ? 'logout' : 'event';
}

/** A token that says what it is for, held to the shape its builder writes. */
function markedKind(payload: Claims, hasClient: boolean): IntrospectedKind {
  if (payload.token_use === SESSION_TOKEN_USE) return 'session';
  if (!hasClient) return 'unknown';
  if (payload.token_use === EXCHANGE_TOKEN_USE) return 'delegated';
  return payload.token_use === CLIENT_TOKEN_USE && payload.act === undefined ? 'client' : 'unknown';
}

/**
 * The kinds a resource server is told are active: a person's access token, a
 * client's own token and an exchanged token. A session token opens this
 * server's own endpoints only; an ID token, a logout token and an event token
 * are messages to a relying party, not credentials; a demo token is a pass
 * its product verifies by signature.
 */
const INTROSPECTABLE: ReadonlySet<IntrospectedKind> = new Set(['access', 'client', 'delegated', 'api_key']);

export function isIntrospectableKind(kind: IntrospectedKind): boolean {
  return INTROSPECTABLE.has(kind);
}

/** How a token names the caller that asks about it. */
export interface CallerMatch {
  /** The caller proved who it is (a confidential client with its secret). */
  proven: boolean;
  /** The token's audience includes the caller: its client id, or a URL on one of its own origins. */
  audience: boolean;
  /** The token was issued to the caller. */
  client: boolean;
}

export type IntrospectionCaller = ResourceBoundClient;

function audiences(aud: unknown): string[] {
  if (typeof aud === 'string') return [aud];
  return Array.isArray(aud) ? aud.filter((a): a is string => typeof a === 'string') : [];
}

/**
 * The caller rule: a caller is told a token is active only when the token
 * names it, as its resource server (`aud`) or as the client it was issued to
 * (`client_id`). A public client has no secret, so naming its id proves
 * nothing and it matches no token. A self-registered client (`dcr_*`, a
 * metadata document) chose its own redirect URIs, so an origin of one makes
 * it nobody's resource server: it is told about the tokens issued to it.
 */
export function callerMatch(caller: IntrospectionCaller, claims: Claims): CallerMatch {
  return {
    proven: caller.isPublic !== true,
    audience:
      audienceIncludes(claims.aud, caller.clientId) ||
      (!isSelfRegisteredClientId(caller.clientId) &&
        audiences(claims.aud).some((aud) => isOwnResource(caller, aud))),
    client: claims.client_id === caller.clientId,
  };
}

export function callerAllowed(match: CallerMatch): boolean {
  return match.proven && (match.audience || match.client);
}

/** One word for the metric label. */
export function callerLabel(match: CallerMatch): 'audience' | 'client' | 'none' | 'unproven' {
  if (!match.proven) return 'unproven';
  if (match.audience) return 'audience';
  return match.client ? 'client' : 'none';
}

/** Why an answer is what it is. Recorded, never part of the response. */
export type IntrospectionVerdict =
  | 'active'
  /** Active only because the caller rule is in observe mode. */
  | 'active_caller_mismatch'
  | 'caller_mismatch'
  | 'not_recognised'
  | 'kind_not_introspectable'
  | 'client_suspended'
  | 'account_disabled'
  | 'account_missing';
