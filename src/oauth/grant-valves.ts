import { refuseDemoPersona } from '../auth/demo-boundary';
import { refuseUnverifiedEmail } from '../auth/verified-email';
import { refuseDisabledAccount } from '../account/account-state';

type Lookup = Parameters<typeof refuseDemoPersona>[0] &
  Parameters<typeof refuseDisabledAccount>[0] &
  Parameters<typeof refuseUnverifiedEmail>[0];

/**
 * The account checks every approval passes, in one call: no authorization
 * code, remembered consent or device approval for a demo persona
 * (demo-boundary.ts), for a disabled account (account-state.ts), or for a
 * password account whose address is unverified (verified-email.ts).
 *
 * One function for the three places a signed-in person can start a grant
 * (OAuthService.createAuthorizationCode, ConsentService.record,
 * DeviceFlowService.approve), so a rule added here holds on all of them. The
 * token issuer asks the same three questions again when the grant is redeemed
 * (OAuthTokenIssuerService.generateTokens).
 */
export async function refuseGrantFor(
  prisma: Lookup,
  settings: Parameters<typeof refuseUnverifiedEmail>[1],
  userId: string,
): Promise<void> {
  await refuseDemoPersona(prisma, userId);
  await refuseDisabledAccount(prisma, userId);
  await refuseUnverifiedEmail(prisma, settings, userId);
}
