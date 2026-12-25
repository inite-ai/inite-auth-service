import type { ExecutionContext } from '@nestjs/common';
import { SetMetadata, UnauthorizedException } from '@nestjs/common';
import { refusal } from '../common/problem/refusal';
import type { AuthenticatedUser } from './authenticated-user';

/**
 * Which of the tokens this server signs is a sign-in at this server's own
 * endpoints.
 *
 * Every token is signed with the one key set and the one issuer, so the
 * signature says only "INITE Auth made this". What it was made FOR is said by
 * two claims, and the verifier reads both:
 *
 *  - `token_use: "session"` with `aud` = this issuer: the first-party token a
 *    sign-in hands the login/account/admin UI. The only token that opens
 *    Auth's own endpoints by default.
 *  - `token_use: "client"`: a client_credentials token. A machine, admitted
 *    only by the guards written for machines (SCIM, partner roles, app orgs,
 *    storefront orgs).
 *  - a user access token (`userId` + `client_id`): made for a client and an
 *    audience. Not a sign-in here, except at `/oauth/userinfo` (any audience,
 *    OIDC Core §5.3) and at the routes marked {@link AcceptsAuthResourceToken}
 *    when its audience includes this issuer and its client is first-party.
 *  - anything else (ID token, logout token, security event token, exchanged
 *    token): never a bearer credential here.
 */
export const SESSION_TOKEN_USE = 'session';
export const CLIENT_TOKEN_USE = 'client';

/** Runtime key holding when audience enforcement began (migration 0039). */
export const TOKEN_USE_SINCE_KEY = 'TOKEN_USE_ENFORCED_SINCE';

/** Old code may still be signing for this long after the migration ran. */
const ROLLOUT_SLACK_MS = 15 * 60 * 1000;
/** After this the unmarked shape is never read again. */
const GRACE_MS = 2 * 60 * 60 * 1000;

/**
 * Tokens signed before the marker existed live at most one hour. They are
 * read by their old shape only if they were signed before the upgrade (plus
 * the roll-out slack) and only for two hours after it. No stamp = no grace.
 */
export function withinLegacyGrace(
  since: string | undefined,
  iat: unknown,
  now: number = Date.now(),
): boolean {
  const start = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(start) || typeof iat !== 'number') return false;
  return now <= start + GRACE_MS && iat * 1000 <= start + ROLLOUT_SLACK_MS;
}

export function audienceIncludes(aud: unknown, value: string): boolean {
  if (typeof aud === 'string') return aud === value;
  return Array.isArray(aud) && aud.includes(value);
}

export type AccessTokenRule = 'any-audience' | 'auth-resource';
const ACCESS_TOKEN_RULE = 'inite:accepts-access-token';

/** OIDC userinfo: answers the access token of any client, whatever its audience. */
export const AcceptsAnyAccessToken = () => SetMetadata(ACCESS_TOKEN_RULE, 'any-audience');

/**
 * Self-service routes a first-party product may call for the signed-in person
 * with an access token it asked for with `resource=<issuer>`.
 */
export const AcceptsAuthResourceToken = () => SetMetadata(ACCESS_TOKEN_RULE, 'auth-resource');

function ruleOf(context: ExecutionContext): AccessTokenRule | undefined {
  return (Reflect.getMetadata(ACCESS_TOKEN_RULE, context.getHandler()) ??
    Reflect.getMetadata(ACCESS_TOKEN_RULE, context.getClass())) as AccessTokenRule | undefined;
}

/**
 * The one decision every bearer guard makes after the signature held: is this
 * kind of token a credential at THIS route. Fails closed: a guard that does
 * not say it takes machines takes none.
 */
export function assertTokenAcceptedHere(
  context: ExecutionContext,
  user: AuthenticatedUser | undefined,
  opts: { machines: boolean },
): void {
  if (!user) throw new UnauthorizedException();
  if (user.kind === 'machine') {
    if (!opts.machines) throw refusal(new UnauthorizedException('user access token required'), 'unauthenticated');
    return;
  }
  if (user.tokenUse === 'session') return;
  const rule = ruleOf(context);
  if (rule === 'any-audience') return;
  if (rule === 'auth-resource' && user.authResource === true) return;
  throw refusal(new UnauthorizedException('This token was not issued for this server'), 'unauthenticated');
}
