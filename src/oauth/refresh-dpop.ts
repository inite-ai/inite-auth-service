import { BadRequestException } from '@nestjs/common';
import { DpopProofError } from './dpop.service';

/**
 * The DPoP proof of a refresh request, as validated at the token endpoint
 * (dpop-request.service.ts): the key it proves and whether DPOP_ENABLED lets
 * it bind what is newly issued.
 */
export interface RefreshProof {
  jkt?: string;
  honoured: boolean;
}

/** The key a new refresh token is bound to: a public client's only (RFC 9449 §5). */
export function boundRefreshKey(
  client: { isPublic?: boolean | null } | null | undefined,
  dpopJkt: string | undefined,
): string | null {
  return client?.isPublic === true && dpopJkt ? dpopJkt : null;
}

export type RefreshBindingFailure = 'missing' | 'key_mismatch';

/** Raised by {@link refreshKey}; carries the reason for the audit row. */
export class RefreshBindingRefused extends Error {
  constructor(
    readonly reason: RefreshBindingFailure,
    readonly response: BadRequestException,
  ) {
    super(`refresh token binding: ${reason}`);
  }
}

/**
 * RFC 9449 §5: "the refresh token MUST be bound to the respective public
 * key. The binding MUST be validated when the refresh token is later
 * presented". Returns the key the rotation carries on:
 *
 *  - a bound token: its key, and only with a proof from that same key
 *    (none = `invalid_dpop_proof`, another key = `invalid_grant`);
 *  - a token that is not bound: the proven key when DPOP_ENABLED honours it
 *    (a public client's family becomes bound from this rotation on, a
 *    confidential client gets a bound access token), else none.
 */
export function refreshKey(
  token: { dpopJkt: string | null },
  proof: RefreshProof | undefined,
): string | undefined {
  if (!token.dpopJkt) return proof?.honoured ? proof.jkt : undefined;
  if (!proof?.jkt) {
    throw new RefreshBindingRefused(
      'missing',
      new DpopProofError('missing', 'required, this refresh token is bound to a key'),
    );
  }
  if (proof.jkt !== token.dpopJkt) {
    throw new RefreshBindingRefused(
      'key_mismatch',
      new BadRequestException({
        error: 'invalid_grant',
        error_description: 'DPoP proof key is not the key this refresh token is bound to',
      }),
    );
  }
  return token.dpopJkt;
}
