import { BadRequestException } from '@nestjs/common';

/** Why a DPoP proof (RFC 9449 §4.3) was refused: the code audit rows carry. */
export type DpopFailureReason =
  | 'malformed'
  | 'typ'
  | 'alg'
  | 'jwk'
  | 'signature'
  | 'htm'
  | 'htu'
  | 'iat'
  | 'jti'
  | 'replayed'
  | 'ath'
  | 'key_mismatch'
  | 'missing';

/**
 * Message prefix `DPoP proof` is what the token endpoint's error mapper turns
 * into `invalid_dpop_proof` (oauth-errors.ts).
 */
export class DpopProofError extends BadRequestException {
  constructor(
    readonly reason: DpopFailureReason,
    description: string,
  ) {
    super(`DPoP proof: ${description}`);
  }
}
