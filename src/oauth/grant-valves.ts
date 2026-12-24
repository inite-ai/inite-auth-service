import { refuseDemoPersona } from '../auth/demo-boundary';
import { refuseUnverifiedEmail } from '../auth/verified-email';
import { refuseDisabledAccount } from '../account/account-state';

type Lookup = Parameters<typeof refuseDemoPersona>[0] &
  Parameters<typeof refuseDisabledAccount>[0] &
  Parameters<typeof refuseUnverifiedEmail>[0];

/**
 * The valves every code-issuing path passes, in one call: no authorization
 * code for a demo persona (demo-boundary.ts), for a disabled account
 * (account-state.ts), or for a password account whose address is unverified
 * (verified-email.ts).
 */
export async function refuseCodeFor(
  prisma: Lookup,
  settings: Parameters<typeof refuseUnverifiedEmail>[1],
  userId: string,
): Promise<void> {
  await refuseDemoPersona(prisma, userId);
  await refuseDisabledAccount(prisma, userId);
  await refuseUnverifiedEmail(prisma, settings, userId);
}
