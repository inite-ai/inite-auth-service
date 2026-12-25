import type { SettingsService } from '../common/settings/settings.service';
import { expirySeconds } from './token-expiry';
import type { OperatorGrant } from './operator-grant';

/** Access-token expiry and the operator's proof, resolved once per token issuance (`iss` is set at signing). */
export interface SigningContext {
  /** Access/id-token lifetime in seconds: signed as `exp` and reported as `expires_in`. */
  accessTokenTtl: number;
  /** `amr` + `auth_time` of an operator's token under the passkey rule; else empty. */
  operatorProof: { amr?: string[]; auth_time?: number };
}

export function signingContext(
  settings: SettingsService,
  operator: Pick<OperatorGrant<unknown>, 'proof' | 'ttlCap'>,
): SigningContext {
  const ttl = expirySeconds(settings.value('JWT_ACCESS_TOKEN_EXPIRY', '10m'), 600);
  return {
    // A token that says "operator" under the passkey rule is short-lived.
    accessTokenTtl: operator.ttlCap === undefined ? ttl : Math.min(ttl, operator.ttlCap),
    operatorProof: operator.proof,
  };
}
