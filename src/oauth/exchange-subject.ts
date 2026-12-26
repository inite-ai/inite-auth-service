import { BadRequestException } from '@nestjs/common';
import { audienceIncludes, CLIENT_TOKEN_USE, SESSION_TOKEN_USE } from '../auth/token-use';

/** The mark of a token that came out of an RFC 8693 exchange. */
export const EXCHANGE_TOKEN_USE = 'exchange';

const invalidGrant = (description: string) =>
  new BadRequestException({ error: 'invalid_grant', error_description: description });

type Claims = Record<string, unknown>;

/**
 * What may be exchanged, and by whom (RFC 8693). The signature
 * says only that this server made the token; these rules say it was made for
 * the client now presenting it:
 *
 *  - a subject is an access token: a person's (it names `userId`) or the
 *    exchanging client's own client_credentials token. Auth's own session
 *    token, an ID token, a logout or event token is not a subject;
 *  - it was issued to the exchanging client, or names it in `aud`: a token
 *    made for another party is not this client's to trade;
 *  - a token that already came out of an exchange is not exchanged again, so
 *    a delegation cannot renew itself.
 */
export function assertExchangeableSubject(subject: Claims, clientId: string): void {
  assertExchangeable(subject, clientId, 'subject_token');
}

function assertExchangeable(
  token: Claims,
  clientId: string,
  name: 'subject_token' | 'actor_token',
): void {
  if (token.token_use === EXCHANGE_TOKEN_USE || token.token_use === SESSION_TOKEN_USE) {
    throw invalidGrant(`${name} is not an exchangeable access token`);
  }
  const person = typeof token.userId === 'string';
  if (!person) {
    // No person: only this client's own client_credentials token (an
    // exchanged token has dropped its userId and carries `act`).
    const own = token.token_use === CLIENT_TOKEN_USE && token.client_id === clientId;
    if (!own || token.act !== undefined) {
      throw invalidGrant(`${name} is not an exchangeable access token`);
    }
    return;
  }
  if (token.client_id !== clientId && !audienceIncludes(token.aud, clientId)) {
    throw invalidGrant(`${name} was not issued to this client`);
  }
}

/**
 * An actor token is held to the subject's rules (an access token, never an
 * exchanged one or Auth's own session token) and to one more: it names the
 * caller itself, never a third party's subject.
 */
export function assertOwnActor(actor: Claims, clientId: string): void {
  assertExchangeable(actor, clientId, 'actor_token');
  if (actor.client_id !== clientId) {
    throw invalidGrant('actor_token was not issued to this client');
  }
}

/**
 * The exchanged token never outlives its subject: seconds left on the
 * subject, capped by the usual lifetime.
 */
export function exchangedTtl(subject: Claims, ttl: number, now: number = Date.now()): number {
  if (typeof subject.exp !== 'number') throw invalidGrant('subject_token has no expiry');
  const left = Math.floor(subject.exp - now / 1000);
  if (left <= 0) throw invalidGrant('subject_token is expired');
  return Math.min(ttl, left);
}
