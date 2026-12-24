import type { ConfigService } from '@nestjs/config';
import type { SettingsService } from '../common/settings/settings.service';
import { expirySeconds } from './token-expiry';
import type { OperatorGrant } from './operator-grant';

/** Issuer + access-token expiry resolved once per token issuance. */
export interface SigningContext {
  issuer: string;
  /** Access/id-token lifetime in seconds: signed as `exp` and reported as `expires_in`. */
  accessTokenTtl: number;
  /** `amr` + `auth_time` of an operator's token under the passkey rule; else empty. */
  operatorProof: { amr?: string[]; auth_time?: number };
}

export function signingContext(
  config: ConfigService,
  settings: SettingsService,
  operator: Pick<OperatorGrant<unknown>, 'proof' | 'ttlCap'>,
): SigningContext {
  const ttl = expirySeconds(settings.value('JWT_ACCESS_TOKEN_EXPIRY', '10m'), 600);
  return {
    issuer: config.get<string>('JWT_ISSUER', 'http://localhost:3002'),
    // A token that says "operator" under the passkey rule is short-lived.
    accessTokenTtl: operator.ttlCap === undefined ? ttl : Math.min(ttl, operator.ttlCap),
    operatorProof: operator.proof,
  };
}
