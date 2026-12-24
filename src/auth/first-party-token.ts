import type { User } from '@prisma/client';
import type { SettingsService } from '../common/settings/settings.service';
import {
  isOperatorAccount,
  operatorRequiresPasskey,
  operatorTokenTtlSeconds,
  passkeyClaims,
  type PasskeyAuthn,
} from './operator-assurance';

/** What a first-party token is signed from; `metadata` marks a demo persona and an operator. */
export type TokenSubject = Pick<User, 'id' | 'did' | 'email' | 'emailVerified' | 'name'> & {
  metadata?: unknown;
};

/**
 * The claims and lifetime of the first-party token a sign-in or the session
 * hands the login/account/admin UI. It states a passkey ceremony (`amr`,
 * `auth_time`) only when one stands behind the session: the admin guard reads
 * that (operator-assurance.ts). Under OPERATOR_REQUIRES_PASSKEY an operator's
 * token is as short as any token that opens operator power.
 */
export function firstPartyToken(
  settings: SettingsService | undefined,
  user: TokenSubject,
  authn?: PasskeyAuthn,
): { payload: Record<string, unknown>; expiresIn: '1h' | number } {
  const ruled = settings && operatorRequiresPasskey(settings) && isOperatorAccount(user);
  return {
    payload: {
      sub: user.did,
      userId: user.id,
      email: user.email,
      email_verified: user.emailVerified,
      name: user.name,
      ...(authn ? passkeyClaims(authn) : null),
    },
    expiresIn: ruled ? Math.min(3600, operatorTokenTtlSeconds(settings)) : '1h',
  };
}
